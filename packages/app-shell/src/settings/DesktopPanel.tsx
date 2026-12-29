import { useState, useEffect } from 'react'
import { Monitor, ExternalLink, RefreshCw } from 'lucide-react'
import type { DesktopStatus, DesktopUpdate } from '@astelume/platform-bridge'
import { OpticalButton, Switch } from '@astelume/ui-kit'
import { HotkeyPanel } from './HotkeyPanel'
import { SectionTitle } from '../shared'
import { useShell } from '../context'

export function DesktopPanel() {
  const {
    adapter: { desktop, shell },
    notify,
    navigate,
  } = useShell()
  const [tray, setTray] = useState<DesktopStatus>()
  const [update, setUpdate] = useState<DesktopUpdate>()
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void desktop
      ?.traySettings()
      .then((v) => {
        if (active) setTray(v)
      })
      .catch(() => {
        if (active) setError('未能读取托盘设置')
      })
    return () => {
      active = false
    }
  }, [desktop])
  if (!desktop) return null
  async function check() {
    setBusy(true)
    setError('')
    setUpdate(undefined)
    try {
      setUpdate(await desktop!.checkUpdate())
    } catch {
      setError('无法获取有效的版本清单，请检查直连网络后重试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel padded">
      <SectionTitle title="桌面客户端" icon={Monitor}>
        {tray && <span className="tag mono">v{tray.version}</span>}
      </SectionTitle>
      <div className="stack">
        <div className="spread setting-switch">
          <div>
            <h3>关闭时最小化到托盘</h3>
            <p className="subtle">
              {tray && !tray.available
                ? '托盘不可用，关闭窗口将安全退出。'
                : '保留代理内核和已开启的任务轮询。退出时先恢复本机代理。'}
            </p>
          </div>
          <Switch
            label="关闭时最小化到托盘"
            checked={tray?.resident ?? false}
            disabled={!tray?.available || saving}
            onChange={(next) => {
              setSaving(true)
              void desktop
                .traySettings(next)
                .then(setTray)
                .catch(() => notify('无法保存托盘设置'))
                .finally(() => setSaving(false))
            }}
          />
        </div>
        <div className="spread wrap">
          <h3>系统代理与应用出站</h3>
          <OpticalButton onClick={() => navigate('network')}>管理网络代理</OpticalButton>
        </div>
        <HotkeyPanel />
        <OpticalButton onClick={() => void check()} disabled={busy}>
          <RefreshCw size={15} />
          {busy ? '正在直连检查…' : '检查客户端更新'}
        </OpticalButton>
        {error && (
          <p role="alert" className="signal">
            {error}
          </p>
        )}
        {update && (
          <div className="stack release-details">
            <h3 role="status">
              {update.newer ? '发现新版本' : '未发现更新，发布版本'} · v{update.version}
            </h3>
            <p className="subtle">{update.notes || '本次未提供更新说明，可前往官方下载页查看。'}</p>
            {update.checksums.map(({ kind, sha256 }) => (
              <div key={kind}>
                <small>{kind} · SHA-256</small>
                <code>{sha256}</code>
              </div>
            ))}
            <OpticalButton
              onClick={() =>
                void shell
                  .openExternal('https://astelume.cc.cd/downloads/client/')
                  .catch(() => notify('无法打开官方下载页'))
              }
            >
              <ExternalLink size={15} />
              打开官方下载页
            </OpticalButton>
          </div>
        )}
      </div>
    </section>
  )
}
