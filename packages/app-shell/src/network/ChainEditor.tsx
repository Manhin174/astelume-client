import { useState } from 'react'
import { ArrowDown, Download, Route } from 'lucide-react'
import { CodeFrame, OpticalButton, SegmentedPill } from '@astelume/ui-kit'
import {
  chainPreview,
  singBoxPreview,
  checkTunTargets,
  nodeTypes,
  landingTypes,
  proxyCores,
  type ProxyNode,
  type ProxyCore,
} from '@astelume/core-sdk'
import type { NetworkService, NetworkStatus } from '@astelume/platform-bridge'
import { parse, stringify } from 'yaml'
import { useShell } from '../context'
import { exportFile } from '../exportFile'
import { SectionTitle, SelectField } from '../shared'

export interface NetworkProps {
  status?: NetworkStatus
  service?: NetworkService
  busy: boolean
  run: (
    operation: (api: NetworkService) => Promise<NetworkStatus>,
    message: string,
    emergency?: boolean,
  ) => Promise<void>
}
const protocols = landingTypes.map((value) => ({ value, label: value.toUpperCase() }))
const [yamlCore, jsonCore] = [proxyCores[0]!, proxyCores[1]!]
function draft(front: boolean): ProxyNode {
  return {
    id: front ? 'node-preview' : 'exit-preview',
    type: front ? landingTypes[0]! : landingTypes[1]!,
    port: front ? 1080 : 8080,
    server: front ? 'front.example' : 'exit.example',
    authenticated: false,
  }
}
function Endpoint({
  node,
  onChange,
  front = false,
}: {
  node: ProxyNode
  onChange: (next: ProxyNode) => void
  front?: boolean
}) {
  const title = front ? '前置' : '落地'
  return (
    <div className="net-fields">
      <div className="field">
        <span>协议</span>
        <SelectField
          label={title + '协议'}
          value={node.type}
          options={
            front ? nodeTypes.map((value) => ({ value, label: value.toUpperCase() })) : protocols
          }
          onChange={(type) => onChange({ ...node, type })}
        />
      </div>
      <label className="field">
        {title}主机
        <input
          autoCapitalize="none"
          spellCheck={false}
          className="input mono"
          value={node.server}
          onChange={(e) => onChange({ ...node, server: e.target.value.trim() })}
        />
      </label>
      <label className="field">
        {title}端口
        <input
          type="number"
          min={1}
          max={65535}
          className="input mono"
          value={node.port || ''}
          onChange={(e) => onChange({ ...node, port: Number(e.target.value) })}
        />
      </label>
    </div>
  )
}
export function ChainEditor({ status, service, busy, run }: NetworkProps) {
  const { adapter, notify, gateway } = useShell()
  const [sample, setSample] = useState(() => draft(true))
  const [exit, setExit] = useState(() => (service ? { ...draft(false), server: '' } : draft(false)))
  const [id, setId] = useState('')
  const [format, setFormat] = useState<ProxyCore>(yamlCore)
  const sing = (service ? status?.selected : format) === jsonCore
  const label = sing ? 'JSON' : 'YAML'
  const [mixed, setMixed] = useState<number>()
  const [edit, setEdit] = useState(false)
  const port = mixed ?? status?.running?.mixedPort ?? 7890
  const nodes = status?.nodes ?? []
  const front = service
    ? (nodes.find((n) => n.id === (id || status?.running?.frontId)) ?? nodes[0])
    : sample
  const landing = service ? status?.landing : exit
  const active = !!status?.running
  const tun = status?.privileges?.windowsTun
  const [targets, setTargets] = useState('')
  const [reviewed, setReviewed] = useState('')
  const ips = targets
    .trim()
    .split(/[\s,，]+/)
    .filter(Boolean)
  const revision = status?.ownership.revision
  const review = JSON.stringify([
    revision,
    ips,
    front?.id,
    landing?.id,
    port,
    status?.selected,
    status?.core?.sha256,
  ])
  let invalidTargets = ''
  try {
    checkTunTargets(ips, [front?.server ?? '', landing?.server ?? ''])
  } catch (e) {
    invalidTargets = e instanceof Error ? e.message : '请核对目标地址'
  }
  const canStart = !!(
    status?.core &&
    front &&
    landing &&
    !edit &&
    !busy &&
    !active &&
    revision &&
    tun?.state === 'available' &&
    !invalidTargets
  )
  let preview = '',
    error = ''
  if (front && landing) {
    try {
      if (sing) preview = JSON.stringify(singBoxPreview(front, landing, port), null, 2)
      else {
        const cfg = chainPreview(front, landing, port)
        const yaml = stringify(cfg, { lineWidth: 0 })
        if (JSON.stringify(parse(yaml)) !== JSON.stringify(cfg)) throw new Error()
        preview = '# Astelume · TCP 编排模板，未包含认证与订阅私有传输字段\n' + yaml
      }
      if (gateway.containsSecret(preview)) {
        preview = ''
        error = '模板可能包含凭据，请检查节点地址。'
      }
    } catch (e) {
      error =
        e instanceof Error && e.message && e.message !== 'Invalid URL'
          ? e.message
          : '请核对主机与端口'
    }
  }
  async function download() {
    try {
      if (
        await exportFile(
          adapter,
          'astelume-chain.' + label.toLowerCase(),
          preview,
          'application/' + label.toLowerCase(),
        )
      )
        notify('已导出脱敏模板')
    } catch {
      notify('无法保存模板')
    }
  }
  return (
    <section className="panel padded stack">
      <SectionTitle title="TCP 链式出站" icon={Route}>
        <span className="tag">{sing ? jsonCore + ' · detour' : yamlCore + ' · dialer-proxy'}</span>
      </SectionTitle>
      {!service && (
        <SegmentedPill<ProxyCore>
          label="模板格式"
          value={format}
          onChange={setFormat}
          options={[
            { value: yamlCore, label: yamlCore + ' YAML' },
            { value: jsonCore, label: jsonCore + ' JSON' },
          ]}
        />
      )}
      <div className="net-stage">
        <div className="row">
          <span className="net-step mono">01</span>
          <h3>前置节点</h3>
        </div>
        {service ? (
          <>
            <SelectField
              label="前置节点"
              disabled={busy || !nodes.length}
              value={front?.id ?? ''}
              onChange={setId}
              options={
                nodes.length
                  ? nodes.map((n) => ({
                      value: n.id,
                      label:
                        n.type.toUpperCase() +
                        ' · ' +
                        n.server +
                        ':' +
                        n.port +
                        ' · ' +
                        n.id.slice(-6),
                    }))
                  : [{ label: '请先同步套餐或外部订阅', value: '' }]
              }
            />
            {front && (
              <small className="mono">
                {front.id} · {front.authenticated ? '原生已载入认证' : '无账号认证'}
              </small>
            )}
          </>
        ) : (
          <Endpoint front node={sample} onChange={setSample} />
        )}
      </div>
      <ArrowDown className="net-arrow" size={18} aria-hidden />
      <div className="net-stage">
        <div className="row">
          <span className="net-step mono">02</span>
          <h3>自有落地代理</h3>
        </div>
        {!service ? (
          <Endpoint node={exit} onChange={setExit} />
        ) : landing && !edit ? (
          <>
            <code>
              {landing.type.toUpperCase()} · {landing.server}:{landing.port}
            </code>
            <div className="row wrap">
              <small>{landing.authenticated ? '账号与密码已存入独立密钥链' : '无认证'}</small>
              <OpticalButton
                variant="ghost"
                disabled={busy || active}
                onClick={() => {
                  setExit(landing)
                  setEdit(true)
                }}
              >
                更换落地
              </OpticalButton>
              <OpticalButton
                variant="ghost"
                disabled={busy || active}
                onClick={() => void run((api) => api.landing(null), '已清除落地凭据')}
              >
                清除
              </OpticalButton>
            </div>
          </>
        ) : (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget
              const input = new FormData(form)
              const type = exit.type === 'http' ? 'http' : landingTypes[0]!
              const profile = {
                type,
                server: exit.server,
                port: exit.port,
                username: String(input.get('login') ?? ''),
                password: String(input.get('pass') ?? ''),
              } as const
              form.reset()
              void run(async (api) => {
                const result = await api.landing(profile)
                setEdit(false)
                return result
              }, '落地代理已保存')
            }}
          >
            <Endpoint node={exit} onChange={setExit} />
            <div className="utility-pair">
              <label className="field">
                账号（可选）
                <input
                  name="login"
                  className="input"
                  type="password"
                  autoComplete="off"
                  maxLength={255}
                />
              </label>
              <label className="field">
                密码（可选）
                <input
                  name="pass"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  maxLength={255}
                />
              </label>
            </div>
            <div className="row wrap">
              <OpticalButton type="submit" variant="tint" disabled={busy || active || !exit.server}>
                保存至独立密钥链
              </OpticalButton>
              {edit && <OpticalButton onClick={() => setEdit(false)}>取消</OpticalButton>}
            </div>
          </form>
        )}
      </div>
      <div className="spread wrap net-listener">
        <label className="field">
          本地混合端口
          <input
            type="number"
            className="input mono"
            min={1024}
            max={65535}
            disabled={active}
            value={port || ''}
            onChange={(e) => setMixed(Number(e.target.value))}
          />
        </label>
        <code>127.0.0.1:{port || '—'}</code>
        {service && (
          <OpticalButton
            variant="primary"
            disabled={!status?.core || !preview || busy || edit || tun?.state === 'running'}
            onClick={() => {
              if (front && landing)
                void run(
                  (api) =>
                    api.apply(
                      { frontId: front.id, landingId: landing.id, mixedPort: port },
                      active,
                    ),
                  active ? '已校验并热重载' : '内核已启动，系统代理未更改',
                )
            }}
          >
            {active ? '校验并热重载' : '验证并启动'}
          </OpticalButton>
        )}
      </div>
      {service && tun && !active && (
        <details className="net-details">
          <summary>受控 TUN · 指定公网 IPv4</summary>
          <div className="stack utility-result">
            <p>{tun.guidance}</p>
            <p>
              与系统代理互斥。仅为以下地址添加临时 /32 路由，影响所有应用。目标 UDP
              将被拒绝。请勿填写正在使用的远控、DNS 或代理服务器地址。
            </p>
            <label className="field">
              TUN 目标地址
              <textarea
                className="input mono"
                rows={3}
                maxLength={600}
                placeholder="每行一个公网 IPv4，最多 32 个"
                value={targets}
                disabled={busy || tun.state !== 'available'}
                onChange={(e) => {
                  setTargets(e.target.value)
                  setReviewed('')
                }}
              />
            </label>
            {targets.trim() && invalidTargets && (
              <p role="alert" className="signal">
                {invalidTargets}
              </p>
            )}
            <OpticalButton
              disabled={!canStart || !preview}
              onClick={() => {
                if (!canStart || !front || !landing || !revision) return
                if (reviewed !== review) {
                  setReviewed(review)
                  return
                }
                setReviewed('')
                void run(
                  (api) =>
                    api.apply(
                      { frontId: front.id, landingId: landing.id, mixedPort: port },
                      false,
                      { targets: ips, revision, confirm: true },
                    ),
                  '已启动受控 TUN',
                )
              }}
            >
              {reviewed === review ? '确认接管这些目标并启动' : '核对 TUN 路由'}
            </OpticalButton>
          </div>
        </details>
      )}
      {error && (
        <p role="alert" className="signal">
          {error}
        </p>
      )}
      <p className="subtle">
        {tun?.state === 'running'
          ? '受控 TUN 正在运行，另有指定目标路由。'
          : '默认仅代理接入该端口的 TCP 请求。'}
        拒绝 UDP 转发，不接管系统 DNS 或 IPv6。应用仍可能直连，前置协议自身可能使用 UDP。
      </p>
      <div className="spread wrap">
        <small>
          {preview
            ? label + ' 结构校验通过 · 凭据与私有传输参数已省略'
            : '完成两跳配置后可校验并预览'}
        </small>
        <OpticalButton disabled={!preview} onClick={() => void download()}>
          <Download size={15} />
          导出 {label}
        </OpticalButton>
      </div>
      {preview && (
        <details className="net-details">
          <summary>查看脱敏 {label} 模板</summary>
          <CodeFrame language={label.toLowerCase()} code={preview} copy={adapter.shell.copyText} />
        </details>
      )}
    </section>
  )
}
