import { useRef, useState } from 'react'
import { networkPolicy } from '@astelume/core-sdk'
import { ArrowUpRight, ChartPie } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import { xboardOrigin, type Plan } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { SectionTitle } from '../shared'
import { NetPlan, traffic, useLocalPlan } from '../network/NetPlan'
import '../utilities.css'

const date = (time: number | null) =>
  time && Number.isFinite(new Date(time * 1000).getTime())
    ? new Date(time * 1000).toLocaleDateString('zh-CN')
    : '—'
export function Xboard({ initialPlan }: { initialPlan?: Plan }) {
  const { adapter, notify, gateway } = useShell()
  const service = adapter.capabilities.xboard.service
  const [origin, setOrigin] = useState(initialPlan?.origin ?? '')
  const auth = useRef<HTMLInputElement>(null)
  const [hasAuth, setHasAuth] = useState(false)
  const [plan, setPlan] = useLocalPlan(initialPlan)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState(false)
  const [error, setError] = useState('')
  if (!service) return <p className="subtle">此平台不支持 Xboard。</p>
  function clearAuth() {
    if (auth.current) auth.current.value = ''
    setHasAuth(false)
  }
  function siteInput(value: string, complete = false) {
    if (
      (complete
        ? !xboardOrigin(value)
        : !/^(?:[a-z]{0,5}:?\/?\/?|https:\/\/[^/?#\\@%\s\p{Cc}\p{Cf}]+\/?)$/iu.test(value)) ||
      gateway.hasCredential(value) ||
      /sk-|\b[a-f0-9]{64}\b/i.test(value)
    ) {
      setOrigin('')
      setError('这里只需要 HTTPS 站点域名，请勿粘贴订阅链接或凭据。')
      return
    }
    setError('')
    setOrigin(value)
  }
  async function read(save: boolean) {
    if (!service || busy) return
    setError('')
    setBusy(true)
    const authorization = auth.current?.value ?? ''
    clearAuth()
    try {
      if (
        save &&
        (gateway.hasCredential(authorization) ||
          gateway.hasCredential(origin) ||
          [gateway.settings.apiKey, gateway.settings.token]
            .filter(Boolean)
            .includes(authorization.trim().replace(/^Bearer\s+/i, '')))
      )
        throw new Error()
      const next =
        !save && plan?.snapshot && service.sync
          ? await service.sync.snapshot()
          : await service.plan(save ? { origin, authorization } : undefined)
      setPlan(next)
      setEdit(!next)
      if (next) {
        setOrigin(next.origin)
        adapter.capabilities.xboard.state = 'available'
      }
    } catch {
      setPlan(null)
      setError('套餐读取失败，请核对独立的 Xboard 授权、HTTPS 站点及跨域设置。')
      setEdit(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel padded stack xboard-panel">
      <SectionTitle title="Xboard 付费套餐" icon={ChartPie}>
        <OpticalButton disabled={busy} variant="tint" onClick={() => void read(false)}>
          {busy
            ? '正在读取'
            : plan?.snapshot
              ? '读取同步摘要'
              : plan
                ? '刷新套餐'
                : '读取已授权套餐'}
        </OpticalButton>
      </SectionTitle>
      {plan?.snapshot ? (
        <NetPlan plan={plan} />
      ) : (
        plan && (
          <>
            <div className="spread wrap">
              <strong>{plan.name || '套餐名称未知'}</strong>
              <code>{plan.origin}</code>
            </div>
            <div className="utility-pair">
              <div className="utility-result">
                <span>已用 / 套餐流量</span>
                <code>
                  {traffic(plan.used)} / {traffic(plan.quota)}
                </code>
              </div>
              <div className="utility-result">
                <span>到期 / 流量重置</span>
                <code>
                  {date(plan.expiresAt)} / {date(plan.resetAt)}
                </code>
              </div>
            </div>
            <div className="row wrap">
              <OpticalButton
                onClick={() =>
                  void adapter.shell
                    .openExternal(plan.origin + '/', networkPolicy('payment'))
                    .catch(() => notify('请在浏览器中打开套餐站点'))
                }
              >
                前往套餐官网续费
                <ArrowUpRight size={15} />
              </OpticalButton>
              <span className="subtle">由站点处理订单与支付。</span>
            </div>
          </>
        )
      )}
      <p className="subtle">
        只读访问你授权的站点。与 New API 密钥和账号分开管理。
        {service.persistence === 'session'
          ? '授权值仅在本页内存中保留。'
          : '验证后存入独立系统密钥链。'}
      </p>
      <div className="row wrap">
        <OpticalButton
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setEdit(!edit)
            clearAuth()
            setError('')
          }}
        >
          {edit ? '收起设置' : '配置 Xboard'}
        </OpticalButton>
        {(plan || edit) && (
          <OpticalButton
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void service
                .forget()
                .then(() => {
                  setPlan(null)
                  clearAuth()
                  setOrigin('')
                  setEdit(false)
                  setError('')
                  adapter.capabilities.xboard.state = 'permission_required'
                  notify('已清除 Xboard 授权')
                })
                .catch(() => notify('未能清除授权'))
                .finally(() => setBusy(false))
            }}
          >
            清除独立授权
          </OpticalButton>
        )}
      </div>
      {edit && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void read(true)
          }}
        >
          <div className="utility-pair">
            <label className="field">
              Xboard 站点
              <input
                required
                className="input"
                type="url"
                placeholder="https://…"
                value={origin}
                autoComplete="off"
                spellCheck={false}
                maxLength={300}
                onPaste={(e) => {
                  e.preventDefault()
                  siteInput(e.clipboardData.getData('text').trim(), true)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  siteInput(e.dataTransfer.getData('text').trim(), true)
                }}
                onChange={(e) => siteInput(e.target.value)}
              />
            </label>
            <label className="field">
              独立授权值 · auth_data
              <input
                required
                className="input"
                type="password"
                ref={auth}
                spellCheck={false}
                autoComplete="off"
                onInput={(e) => setHasAuth(!!e.currentTarget.value)}
              />
            </label>
          </div>
          <div className="row">
            <OpticalButton type="submit" disabled={busy || !origin || !hasAuth} variant="primary">
              授权并读取
            </OpticalButton>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="signal">
          {error}
        </p>
      )}
    </section>
  )
}
