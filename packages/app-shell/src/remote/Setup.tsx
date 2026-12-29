import { useState } from 'react'
import { Cable, FileCog, Link2, MonitorSmartphone } from 'lucide-react'
import { OpticalButton, CodeFrame, StatusPill } from '@astelume/ui-kit'
import type { RemoteService } from '@astelume/platform-bridge'
import { SectionTitle } from '../shared'
import { useShell } from '../context'
import { exportFile } from '../exportFile'

export function PairHost({
  service,
  reload,
}: {
  service?: RemoteService
  reload: () => Promise<void>
}) {
  const { notify } = useShell()
  const [busy, setBusy] = useState(false)
  const [address, setAddress] = useState('')
  const [label, setLabel] = useState('')
  return (
    <section className="panel padded stack">
      <SectionTitle title="单主机配对" icon={Cable}>
        <StatusPill>{service ? '未配对' : '需原生密钥链'}</StatusPill>
      </SectionTitle>
      <p>使用局域网、Tailscale 私网或你自建的 WSS 地址直连。Astelume 不提供官方中继。</p>
      {service ? (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault()
            const field = e.currentTarget.elements.namedItem('pairCode') as HTMLInputElement
            const code = field.value.trim()
            field.value = ''
            setBusy(true)
            try {
              await service.pair(address.trim(), label.trim(), code)
              notify('已验证主机与设备签名')
            } catch {
              notify('配对未确认，请检查通道、时钟及主机设备列表')
            } finally {
              setBusy(false)
              await reload()
            }
          }}
        >
          <label className="field">
            主机地址
            <input
              type="url"
              required
              className="input mono"
              autoComplete="off"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="ws://192.168.1.10:8976/astelume/v1"
            />
          </label>
          <label className="field">
            本机设备名
            <input
              className="input"
              required
              maxLength={32}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="例如，工作笔记本"
            />
          </label>
          <label className="field">
            一次性配对码
            <input
              className="input mono"
              type="password"
              name="pairCode"
              required
              autoComplete="off"
              minLength={32}
              maxLength={32}
            />
          </label>
          <div className="row wrap">
            <OpticalButton type="submit" variant="primary" disabled={busy}>
              {busy ? '正在验证' : '验证并配对'}
            </OpticalButton>
            <small>Ed25519 · 设备私钥仅保存在本机密钥链</small>
          </div>
        </form>
      ) : (
        <div className="utility-result">
          <strong>浏览器可准备主机配置</strong>
          <p className="subtle">
            请在桌面端进行配对、会话观察与审批。网页不会接收你的配对码或私钥。
          </p>
        </div>
      )}
      <ol className="remote-steps">
        <li>在自有电脑上配置允许的工作区目录，独立启动 Remote Host。</li>
        <li>
          在主机终端输入 <code>pair</code>，两分钟内使用一次配对码。
        </li>
        <li>
          核对主机指纹。可在主机输入 <code>devices</code> 或 <code>revoke 设备ID</code> 管理访问。
        </li>
      </ol>
    </section>
  )
}

export function HostTemplate() {
  const { adapter, notify } = useShell()
  const [root, setRoot] = useState('')
  const [listen, setListen] = useState('127.0.0.1')
  const [port, setPort] = useState(8976)
  const octets = listen.split('.').map(Number)
  const ip =
    octets.length === 4 &&
    octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) &&
    octets.join('.') === listen &&
    (octets[0] === 127 ||
      octets[0] === 10 ||
      (octets[0] === 192 && octets[1] === 168) ||
      (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
      (octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127))
  const valid =
    ip &&
    Number.isInteger(port) &&
    port >= 1024 &&
    port <= 65535 &&
    /^(?:[A-Za-z]:[\\/]|\/)[^\\/]+/.test(root) &&
    !/[\u0000-\u001f]/.test(root) &&
    !root.split(/[\\/]/).includes('..')
  const data = JSON.stringify(
    { listen: listen + ':' + port, allowed_workspaces: { project: root } },
    null,
    2,
  )
  return (
    <section className="panel padded stack">
      <SectionTitle title="主机配置" icon={FileCog}>
        <span className="tag">仅本地生成</span>
      </SectionTitle>
      <div className="remote-fields">
        <label className="field">
          主机私网 IPv4
          <input
            value={listen}
            onChange={(e) => setListen(e.target.value)}
            className="input mono"
          />
        </label>
        <label className="field">
          端口
          <input
            type="number"
            min={1024}
            max={65535}
            value={port || ''}
            onChange={(e) => setPort(Number(e.target.value))}
            className="input mono"
          />
        </label>
      </div>
      <label className="field">
        允许的工作区根目录
        <input
          className="input mono"
          placeholder="D:\Projects\demo"
          value={root}
          onChange={(e) => setRoot(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <p className="subtle">
        默认只监听本机。跨设备时填写主机的 LAN 或 Tailscale IP。自建 WSS 请把{' '}
        <code>/astelume/v1</code> 转发到此监听地址。
      </p>
      {valid && <CodeFrame code={data} language="json" copy={adapter.shell.copyText} />}
      <div className="row wrap">
        <OpticalButton
          disabled={!valid}
          variant="tint"
          onClick={async () => {
            try {
              if (await exportFile(adapter, 'remote-host.json', data, 'application/json'))
                notify('已生成主机配置')
            } catch {
              notify('未能导出配置')
            }
          }}
        >
          导出主机配置
        </OpticalButton>
      </div>
      <p className="subtle">
        配置文件放在工作区之外。模板仅启用本机文本分析与单文件变更。接入计费 Agent
        需要在主机上另行指定程序与可信摘要。
      </p>
      <code className="utility-result">remote-host --config remote-host.json</code>
    </section>
  )
}
export function DesktopLinks() {
  const { copy, notify, adapter } = useShell()
  const [desk, setDesk] = useState('')
  const [sun, setSun] = useState('')
  let safe = ''
  try {
    const url = new URL(sun)
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/'
    )
      safe = url.origin + '/'
  } catch {
    /* Incomplete user entry. */
  }
  return (
    <section className="panel padded stack">
      <SectionTitle title="外部桌面联动" icon={MonitorSmartphone} />
      <p className="subtle">
        仅提供自有工具的入口，不传输桌面、不保存口令。远控任务中没有通用终端。
      </p>
      <div className="utility-pair">
        <div className="stack">
          <label className="field">
            RustDesk 设备 ID
            <input
              inputMode="numeric"
              value={desk}
              autoComplete="off"
              className="input mono"
              placeholder="仅填写设备编号"
              onChange={(e) => setDesk(e.target.value)}
            />
          </label>
          <div>
            <OpticalButton
              disabled={!/^\d{6,20}$/.test(desk)}
              onClick={() => void copy(desk, '已复制 RustDesk 设备 ID')}
            >
              复制 RustDesk 入口
            </OpticalButton>
          </div>
        </div>
        <div className="stack">
          <label className="field">
            Sunshine 管理地址
            <input
              type="url"
              autoComplete="off"
              value={sun}
              placeholder="https://localhost:47990/"
              className="input mono"
              onChange={(e) => setSun(e.target.value)}
            />
          </label>
          <div className="row wrap">
            <OpticalButton disabled={!safe} onClick={() => void copy(safe)}>
              复制地址
            </OpticalButton>
            <OpticalButton
              disabled={!safe}
              onClick={() =>
                void adapter.shell.openExternal(safe).catch(() => notify('请手动打开地址'))
              }
            >
              <Link2 size={15} />
              打开 Sunshine
            </OpticalButton>
          </div>
        </div>
      </div>
    </section>
  )
}
