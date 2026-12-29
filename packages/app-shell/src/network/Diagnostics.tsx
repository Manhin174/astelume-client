import { useState } from 'react'
import { Activity, RadioTower } from 'lucide-react'
import { OpticalButton, SegmentedPill } from '@astelume/ui-kit'
import type { DiagnosticProbe, DiagnosticResult, NetworkService } from '@astelume/platform-bridge'
import { SectionTitle } from '../shared'
import { useShell } from '../context'

const tests: [string, (p: DiagnosticProbe) => string | null][] = [
  ['出口 IP', (p) => p.ip],
  [
    'ASN / 组织',
    (p) => [p.asn !== null ? 'AS' + p.asn : null, p.organization].filter(Boolean).join(' · '),
  ],
  ['地区', (p) => p.region],
  ['DoH · A 记录', (p) => p.dns.join(', ')],
  ['IPv6 出口', (p) => p.ipv6],
  ['站点响应', (p) => (p.httpStatus !== null ? 'HTTP ' + p.httpStatus : null)],
  ['首包估时', (p) => (p.firstByteMs !== null ? p.firstByteMs + ' ms' : null)],
]
function Column({ probe, mode }: { probe: DiagnosticProbe | null; mode: string }) {
  return (
    <section className="net-readings">
      <h3 className="row">
        <RadioTower size={16} />
        {mode}
      </h3>
      <dl>
        {tests.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="mono">{probe ? value(probe) || '未测得' : '—'}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function Diagnostics({ service, running }: { service?: NetworkService; running: boolean }) {
  const { notify } = useShell()
  const [target, setTarget] = useState<'openai' | 'anthropic'>('openai')
  const [result, setResult] = useState<DiagnosticResult>()
  const [busy, setBusy] = useState(false)
  async function measure() {
    if (!service || busy) return
    setBusy(true)
    try {
      setResult(await service.diagnose(target))
    } catch {
      notify('诊断未完成，请检查内核和网络')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel padded">
      <SectionTitle title="出口诊断" icon={Activity}>
        <div className="row wrap">
          <SegmentedPill
            label="诊断目标"
            value={target}
            options={[
              { label: 'OpenAI', value: 'openai', disabled: busy },
              { label: 'Anthropic', value: 'anthropic', disabled: busy },
            ]}
            onChange={(v) => {
              setTarget(v)
              setResult(undefined)
            }}
          />
          <OpticalButton disabled={busy || !service} variant="tint" onClick={() => void measure()}>
            {busy ? '正在检测' : running ? '对比两条路径' : '检测直连'}
          </OpticalButton>
        </div>
      </SectionTitle>
      <p className="subtle">
        手动检测会向 ipwho.is、ipify、Google DNS 与所选站点公开对应出口
        IP。只发送公开查询及站点根路径 HEAD，不使用推理密钥。
      </p>
      <div className="utility-pair net-probes">
        <Column mode="直连" probe={result?.direct ?? null} />
        <Column mode="托管代理" probe={result?.managed ?? null} />
      </div>
      {result && (
        <div className="row wrap mono">
          <span>{result.target}</span>
          <time dateTime={result.checkedAt}>
            {new Date(result.checkedAt).toLocaleString('zh-CN')}
          </time>
        </div>
      )}
      {result?.sameIpv6 === true && (
        <p role="alert" className="signal">
          两条路径出现相同 IPv6 地址，请排查绕行风险。
        </p>
      )}
      <p className="subtle">
        首包估时计至收到响应头。HTTP 4xx 也表示站点可达。DoH 结果仅反映本次查询，无法证明系统 DNS
        或全部 IPv6 流量的实际路径。未测得属于未知。
      </p>
    </section>
  )
}
