import { useCallback, useEffect, useRef, useState } from 'react'
import { Box, DownloadCloud, RefreshCw, ShieldCheck, ShieldAlert, Unplug } from 'lucide-react'
import { OpticalButton, StatusPill, SegmentedPill } from '@astelume/ui-kit'
import { proxyCores, type ProxyCore } from '@astelume/core-sdk'
import type {
  NetworkService,
  NetworkStatus,
  NetworkPrivileges,
  CapabilityState,
  Plan,
} from '@astelume/platform-bridge'
import { PageHeading, SectionTitle, SelectField } from '../shared'
import { useShell } from '../context'
import { Xboard } from '../keys/Xboard'
import { ChainEditor, type NetworkProps } from './ChainEditor'
import { Diagnostics } from './Diagnostics'
import { AccountSync } from './AccountSync'
import '../utilities.css'
import './network.css'

const descriptions: Record<CapabilityState, string> = {
  unsupported: '不支持',
  not_installed: '未安装',
  permission_required: '需要授权',
  available: '可用',
  running: '运行中',
  degraded: '需核对',
}
function Privileges({ data }: { data: NetworkPrivileges }) {
  const rows = [
    ['windowsTun', 'Windows TUN'],
    ['macosNetworkExtension', 'macOS Network Extension'],
    ['linuxNetAdmin', 'Linux CAP_NET_ADMIN'],
  ] as const
  return (
    <section className="panel padded stack">
      <SectionTitle title="特权网络能力" icon={ShieldCheck} />
      {rows.map(([key, name]) => {
        const { state, guidance, destinations, conflicts } = data[key]
        return (
          <div className="stack net-tight" key={key}>
            <div className="spread wrap">
              <strong>{name}</strong>
              <StatusPill
                tone={
                  state === 'running'
                    ? 'positive'
                    : state === 'permission_required' || state === 'degraded'
                      ? 'caution'
                      : 'neutral'
                }
              >
                {descriptions[state]}
              </StatusPill>
            </div>
            {state !== 'unsupported' && <small>{guidance}</small>}
            {conflicts.length > 0 && (
              <p className="signal">
                冲突 · {conflicts.join('、')}。保留 Tailscale 远控通道，排除
                100.64.0.0/10，先使用应用混合端口。
              </p>
            )}
            {destinations.length > 0 && <code>{destinations.join(' · ')}</code>}
          </div>
        )
      })}
    </section>
  )
}
function Subscription({ status, run, busy }: NetworkProps) {
  const { gateway, notify } = useShell()
  const external = useRef<HTMLInputElement>(null)
  const [hasUrl, setHasUrl] = useState(false)
  const report = status?.report
  return (
    <section className="panel padded stack">
      <SectionTitle title="节点订阅" icon={DownloadCloud}>
        <OpticalButton
          disabled={busy}
          variant="tint"
          onClick={() => void run((api) => api.sync(), '已检查 Xboard 订阅')}
        >
          同步 Xboard 节点
        </OpticalButton>
      </SectionTitle>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const url = external.current?.value.trim() ?? ''
          if (external.current) external.current.value = ''
          setHasUrl(false)
          if (!url || gateway.hasCredential(url)) {
            notify('请检查订阅地址，勿使用网关凭据', { tone: 'caution' })
            return
          }
          void run((api) => api.sync(url), '已检查外部订阅')
        }}
      >
        <label className="field">
          外部订阅 · HTTPS
          <input
            className="input"
            autoComplete="off"
            spellCheck={false}
            ref={external}
            onInput={(e) => setHasUrl(!!e.currentTarget.value.trim())}
            type="password"
            maxLength={4096}
            placeholder="仅本次使用，不保存订阅链接"
          />
        </label>
        <div className="row wrap">
          <OpticalButton type="submit" disabled={busy || !hasUrl}>
            拉取并校验
          </OpticalButton>
          <small>Clash YAML / JSON · 上限 1 MiB</small>
        </div>
      </form>
      <p className="subtle">
        新列表替换本次会话的候选节点。只提取连接字段，不导入脚本、规则、控制接口或 DNS 配置。
      </p>
      {report && (
        <div className="utility-result">
          <div className="spread wrap">
            <span className="mono">
              通过 {report.accepted} · 拒绝 {report.rejected} · 提示 {report.warnings.length}
            </span>
            <OpticalButton
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run((api) => api.manage({ action: 'forget-nodes' }), '候选节点已清空')
              }
            >
              清空列表
            </OpticalButton>
          </div>
          {report.warnings.length > 0 && (
            <details className="net-details">
              <summary>查看校验报告</summary>
              <ul>
                {report.warnings.map((item, i) => (
                  <li key={i}>
                    {item.index ? '节点 ' + item.index : '配置段'} ·{' '}
                    <code>{item.field || item.code}</code> · {item.index ? '已拒绝' : '已剥离'}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  )
}

function Core({ status, busy, run }: NetworkProps) {
  const [sha, setSha] = useState('')
  const core = status?.core
  const selected = status?.selected ?? core?.name
  const running = status?.running
  return (
    <section className="panel padded stack">
      <SectionTitle title="代理内核" icon={Box}>
        <StatusPill tone={running ? 'positive' : 'neutral'}>
          {running ? '运行中' : core ? '已安装' : '待安装'}
        </StatusPill>
      </SectionTitle>
      <SegmentedPill<ProxyCore | ''>
        label="选择激活内核"
        value={selected ?? ''}
        options={proxyCores.map((kind) => ({
          value: kind,
          label: kind,
          disabled:
            busy ||
            !status ||
            !!running ||
            status.adapters.some((a) => a.name === kind && !a.supported),
        }))}
        onChange={(kind) => {
          if (!kind || kind === selected) return
          setSha('')
          void run((api) => api.manage({ action: 'select-core', kind }), '已选择 ' + kind)
        }}
      />
      <small>
        {running
          ? '切换前请先停止内核并解除托管。'
          : '请显式选择内核。校验、启动与重载失败时不会切换到另一内核。'}
      </small>
      {status?.degraded && <p className="signal">请检查所选内核的校验记录、凭据或上次退出状态。</p>}
      <div className="spread wrap">
        <strong>
          {selected ?? '请先选择内核'} <span className="mono">{core?.version}</span>
        </strong>
        {running && (
          <code>
            PID {status.pid} · 127.0.0.1:{running.mixedPort}
          </code>
        )}
        {running && (
          <OpticalButton
            disabled={busy}
            onClick={() => void run((api) => api.manage({ action: 'stop' }), '内核已停止')}
          >
            停止内核
          </OpticalButton>
        )}
      </div>
      {core && <code className="net-hash">{core.sha256}</code>}
      {running && (
        <small className="mono">
          {running.frontId} → {running.landingId}
        </small>
      )}
      {!running && (
        <>
          <label className="field">
            预期 SHA-256
            <input
              value={sha}
              spellCheck={false}
              className="input mono"
              placeholder="粘贴可信来源提供的 64 位摘要"
              onChange={(e) => setSha(e.target.value.trim())}
            />
          </label>
          <div className="row wrap">
            <OpticalButton
              disabled={busy || !selected || !/^[0-9a-f]{64}$/i.test(sha)}
              onClick={() => void run((api) => api.install(sha), '已校验摘要及版本')}
            >
              选择本地 EXE 并校验
            </OpticalButton>
          </div>
          <p className="subtle">
            校验后会运行所选程序读取版本。请核对来源，分别安装各内核的可信发行包。
          </p>
        </>
      )}
      <div className="stack net-tight">
        <strong>工作台推理路由</strong>
        <SelectField
          label="工作台推理路由"
          disabled={busy || !status}
          value={status?.inference ?? 'direct'}
          options={[
            { value: 'direct', label: '直连' },
            { value: 'managed-proxy', label: '跟随托管代理', disabled: !running },
            { value: 'specific-outbound', label: '固定当前落地', disabled: !running },
          ]}
          onChange={(route) => {
            if (route === 'specific-outbound') {
              if (running)
                void run(
                  (api) => api.manage({ action: 'inference', route, outbound: running.landingId }),
                  '已固定本次推理出口',
                )
            } else void run((api) => api.manage({ action: 'inference', route }), '推理路由已更新')
          }}
        />
        {status?.outbound && <code>已固定 · {status.outbound}</code>}
        {status?.inference === 'specific-outbound' &&
          running &&
          running.landingId !== status.outbound && (
            <p className="signal">落地已变更，推理请求已暂停。请重新选择路由。</p>
          )}
        <small>
          本次启动有效。托管路径不可用时拒绝该路请求，快速提问、账户、探针与订阅保持直连。
        </small>
      </div>
    </section>
  )
}

function Ownership({ status, busy, run }: NetworkProps) {
  const owner = status?.ownership
  const [confirmation, setConfirmation] = useState('')
  const conflict = owner?.state === 'degraded'
  const external = owner?.state === 'external'
  const held = owner?.state === 'managed'
  const Icon = conflict || external ? ShieldAlert : ShieldCheck
  const [recovering, setRecovering] = useState(false)
  return (
    <section className="panel padded spread wrap net-owner">
      <div className="row">
        <Icon size={20} />
        <div className="stack net-tight">
          <h2>
            {!owner
              ? '系统代理状态待核对'
              : held
                ? '正在托管 Windows 系统代理'
                : external
                  ? '检测到其他系统代理'
                  : conflict
                    ? '系统代理需要核对'
                    : '系统代理未托管'}
          </h2>
          <p className="subtle">
            {conflict
              ? '未覆盖当前设置。若仍指向本地端口，请在 Windows 中核对后解除。'
              : external
                ? '接管前将保存现有代理。请确认其他代理软件已暂停写入。'
                : '仅更改当前用户的系统代理。解除时会核对所有权并恢复原始快照。'}
          </p>
          {owner?.lastEvent && (
            <small>
              最近事件 · <code>{owner.lastEvent}</code>
            </small>
          )}
        </div>
      </div>
      <div className="row wrap">
        {owner && held && (
          <OpticalButton
            disabled={busy}
            onClick={() => void run((api) => api.manage({ action: 'release' }), '已安全解除托管')}
          >
            解除托管
          </OpticalButton>
        )}
        {owner && !conflict && !held && (
          <OpticalButton
            disabled={busy || !status?.running || status.privileges?.windowsTun.state === 'running'}
            variant="tint"
            onClick={() => {
              if (external && confirmation !== owner.revision) {
                setConfirmation(owner.revision)
                return
              }
              setConfirmation('')
              void run(
                (api) =>
                  api.manage({ action: 'enable', revision: owner.revision, takeover: external }),
                '已复核系统代理',
              )
            }}
          >
            {external
              ? confirmation === owner.revision
                ? '确认备份并接管'
                : '手动接管'
              : '启用系统代理'}
          </OpticalButton>
        )}
        {owner?.canRelease && (
          <OpticalButton
            disabled={busy}
            onClick={() =>
              void run(
                (api) => api.manage({ action: 'relinquish', revision: owner.revision }),
                '已放弃托管，系统设置未变更',
              )
            }
          >
            保留外部设置并解除
          </OpticalButton>
        )}
        {owner?.canDisable && (
          <OpticalButton
            disabled={busy}
            onClick={() => {
              if (confirmation !== 'disable:' + owner.revision) {
                setConfirmation('disable:' + owner.revision)
                return
              }
              setConfirmation('')
              void run(
                (api) => api.manage({ action: 'disable-endpoint', revision: owner.revision }),
                '已关闭系统代理，其他设置未变更',
              )
            }}
          >
            {confirmation === 'disable:' + owner.revision
              ? '确认仅关闭系统代理'
              : '停用冲突的本机端点'}
          </OpticalButton>
        )}
        <OpticalButton
          variant="secondary"
          disabled={recovering}
          onClick={async () => {
            setRecovering(true)
            try {
              await run(
                (api) => api.manage({ action: 'emergency' }),
                '已停止内核并检查代理恢复',
                true,
              )
            } finally {
              setRecovering(false)
            }
          }}
        >
          <Unplug size={15} />
          紧急恢复系统网络
        </OpticalButton>
      </div>
    </section>
  )
}

export default function Network() {
  const { adapter, notify, gateway } = useShell()
  const domain = adapter.capabilities.network
  const service = domain.service
  const [status, setStatus] = useState<NetworkStatus>()
  const [synced, setSynced] = useState<{ plan: Plan; revision: number }>()
  const [privileges, setPrivileges] = useState(adapter.capabilities.privileges)
  useEffect(() => {
    if (service || !adapter.capabilities.inspectPrivileges) return
    let active = true
    void adapter.capabilities
      .inspectPrivileges()
      .then((p) => {
        if (active) setPrivileges(p)
      })
      .catch(() => {
        if (active) setError('无法读取系统特权能力')
      })
    return () => {
      active = false
    }
  }, [adapter, service])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const epoch = useRef(0)
  const update = useCallback(
    (next: NetworkStatus) => {
      domain.state =
        next.degraded || next.ownership.state === 'degraded'
          ? 'degraded'
          : next.running
            ? 'running'
            : next.core
              ? 'available'
              : 'not_installed'
      if (next.privileges) {
        adapter.capabilities.privileges = next.privileges
        setPrivileges(next.privileges)
      }
      setStatus(next)
    },
    [domain, adapter],
  )
  const refresh = useCallback(
    async (refreshLanding = true) => {
      if (!service) return
      const ticket = ++epoch.current
      try {
        const next = await service.status(refreshLanding)
        if (ticket === epoch.current) update(next)
      } catch {
        if (ticket === epoch.current) {
          domain.state = 'degraded'
          setError('无法读取托管状态，请检查是否有其他客户端实例。')
        }
      }
    },
    [service, domain, update],
  )
  useEffect(() => {
    void refresh()
    const updateOwnership = () => void refresh(false)
    window.addEventListener('astelume:proxy', updateOwnership)
    return () => {
      window.removeEventListener('astelume:proxy', updateOwnership)
      epoch.current++
    }
  }, [refresh])
  useEffect(() => {
    if (!service || busy || !status?.running) return
    const timer = setInterval(() => {
      if (!document.hidden) void refresh(false)
    }, 5000)
    return () => clearInterval(timer)
  }, [service, busy, !!status?.running, refresh])
  const active = useRef(0)
  const run: NetworkProps['run'] = async (
    operation: (api: NetworkService) => Promise<NetworkStatus>,
    message,
    emergency,
  ) => {
    if (!service || (!emergency && active.current)) return
    const ticket = ++epoch.current
    active.current = ticket
    setBusy(true)
    setError('')
    try {
      const next = await operation(service)
      if (ticket === epoch.current) {
        update(next)
        notify(message)
      }
    } catch (e) {
      if (ticket === epoch.current) {
        setError(
          typeof e === 'string' && e.length < 100 && !/[\\/@]/.test(e) && !gateway.containsSecret(e)
            ? e
            : '操作未完成，请检查授权、端口与校验信息。',
        )
        await refresh()
      }
    } finally {
      if (active.current === ticket) {
        active.current = 0
        setBusy(false)
      }
    }
  }
  const props = { status, busy, run, service }
  return (
    <>
      <PageHeading
        title="网络中心"
        meta={
          <StatusPill tone={status?.running ? 'positive' : 'neutral'}>
            {service ? (status?.running ? '内核运行中' : 'Windows') : '配置预览'}
          </StatusPill>
        }
      >
        {service && (
          <OpticalButton
            variant="ghost"
            disabled={busy}
            aria-label="刷新网络状态"
            onClick={() => {
              setError('')
              void refresh()
            }}
          >
            <RefreshCw size={17} className={busy ? 'spin' : ''} />
          </OpticalButton>
        )}
      </PageHeading>
      <div className="net-workspace stack">
        <div className="net-grid net-account">
          <AccountSync
            busy={busy}
            onSynced={(plan) => {
              setSynced((old) => ({ plan, revision: (old?.revision ?? 0) + 1 }))
              if (service) void run((api) => api.sync(), '已更新 Xboard 候选节点')
            }}
          />
          <Xboard key={synced?.revision} initialPlan={synced?.plan} />
        </div>
        {service ? (
          <Ownership {...props} />
        ) : (
          <section className="panel padded row net-owner">
            <ShieldCheck size={20} />
            <div className="stack net-tight">
              <h2>本页仅作配置预览</h2>
              <p className="subtle">
                可管理 Xboard
                套餐、替换示例地址并导出模板。节点同步、独立密钥链、内核、系统代理与实测需 Windows
                桌面端。浏览器请求遵循系统网络设置。
              </p>
            </div>
          </section>
        )}
        {error && (
          <p role="alert" className="signal">
            {error}
          </p>
        )}
        <div className="net-grid">
          <div className="stack">
            <ChainEditor {...props} />
            {service && <Core {...props} />}
          </div>
          <div className="stack">
            <Privileges data={privileges} />
            {service ? (
              <Subscription {...props} />
            ) : (
              <section className="panel padded stack">
                <SectionTitle title="运行边界" icon={Box} />
                <div className="net-readings">
                  <dl>
                    <div>
                      <dt>{proxyCores[0]}</dt>
                      <dd>Windows · 校验后导入</dd>
                    </div>
                    <div>
                      <dt>{proxyCores[1]}</dt>
                      <dd>Windows · 独立校验与激活</dd>
                    </div>
                    <div>
                      <dt>系统代理</dt>
                      <dd>此平台无权限</dd>
                    </div>
                  </dl>
                </div>
                <p className="subtle">
                  预览只校验节点引用与配置格式。替换示例地址后，仍需在目标设备中单独配置认证与传输参数。
                </p>
              </section>
            )}
          </div>
        </div>
        <Diagnostics service={service} running={!!status?.running} />
      </div>
    </>
  )
}
