import { useState, useEffect } from 'react'
import { Monitor, ExternalLink, RefreshCw } from 'lucide-react'
import type {
  DesktopStatus,
  DesktopUpdate,
  DownloadProgress,
  VerifiedInstaller,
} from '@astelume/platform-bridge'
import { OpticalButton, Switch, ModalDrawer } from '@astelume/ui-kit'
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
  const [progress, setProgress] = useState<DownloadProgress>()
  const [installer, setInstaller] = useState<VerifiedInstaller>()
  const [confirming, setConfirming] = useState(false)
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
    setInstaller(undefined)
    setProgress(undefined)
    try {
      setUpdate(await desktop!.checkUpdate())
    } catch {
      setError('无法获取有效的版本清单，请检查直连网络后重试。')
    } finally {
      setBusy(false)
    }
  }
  const nsis = update?.checksums.find((item) => item.kind === 'windows-nsis')
  async function download() {
    if (!desktop?.downloadUpdate || !update?.newer || !nsis?.downloadUrl || busy) return
    setBusy(true)
    setError('')
    setInstaller(undefined)
    setProgress({ received: 0, total: nsis.bytes ?? null })
    try {
      const result = await desktop.downloadUpdate(update.version, nsis.sha256, setProgress)
      if (result.sha256 !== nsis.sha256) throw new Error()
      setInstaller(result)
    } catch {
      setError('下载或 SHA-256 校验失败。已停止更新，请重新检查版本。')
    } finally {
      setBusy(false)
      setProgress(undefined)
    }
  }
  async function launch() {
    if (!desktop?.launchInstaller || !installer?.canLaunch || busy || !confirming) return
    setConfirming(false)
    setBusy(true)
    setError('')
    try {
      await desktop.launchInstaller(installer.id, true)
      notify('安装程序已启动')
    } catch {
      setError('安装包复检失败或无法启动，请重新下载。')
    } finally {
      setBusy(false)
      setInstaller(undefined)
    }
  }
  const signature = installer?.signature
  const signatureLabel =
    signature &&
    {
      valid: '签名有效',
      unsigned: '未签名',
      invalid: '签名无效或证书链不受信任',
      unavailable: '无法检查签名',
    }[signature.status]
  const ready =
    installer?.canLaunch &&
    ((signature?.status === 'valid' && signature.publisher === 'SignPath Foundation') ||
      (signature?.status === 'unsigned' && !nsis?.signed))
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
          {busy && !update ? '正在直连检查…' : '检查客户端更新'}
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
            {update.checksums.map(({ kind, sha256, signed }) => (
              <div key={kind}>
                <small>
                  {kind} · SHA-256{' '}
                  {signed !== undefined && '· 清单标记为' + (signed ? '已签名' : '未签名')}
                </small>
                <code>{sha256}</code>
              </div>
            ))}
            {update.newer &&
              nsis?.downloadUrl &&
              desktop.downloadUpdate &&
              desktop.launchInstaller && (
                <>
                  <OpticalButton disabled={busy} onClick={() => void download()}>
                    下载并验证安装包
                  </OpticalButton>
                  {progress && (
                    <div role="status">
                      <progress
                        aria-label="安装包下载进度"
                        max={progress.total ?? 1}
                        value={progress.total ? progress.received : undefined}
                      />
                      {' ' + (progress.received / 1048576).toFixed(1) + ' MiB'}
                      {progress.total && ' / ' + (progress.total / 1048576).toFixed(1) + ' MiB'}
                    </div>
                  )}
                  {installer && signature && (
                    <div className="stack">
                      <strong>
                        SHA-256 校验通过 · {(installer.bytes / 1048576).toFixed(1)} MiB
                      </strong>
                      <span>
                        Windows Authenticode · {signatureLabel} {signature.code}
                      </span>
                      {signature.publisher && (
                        <span>
                          证书主体 · <bdi>{signature.publisher}</bdi>
                        </span>
                      )}
                      <small className="subtle">
                        Windows 使用本地证书缓存验证，未在线检查撤销状态。
                      </small>
                      {ready ? (
                        <OpticalButton disabled={busy} onClick={() => setConfirming(true)}>
                          启动安装程序
                        </OpticalButton>
                      ) : (
                        <p role="alert">签名、发布者或发行清单不匹配。已阻止启动。</p>
                      )}
                      {confirming && ready && (
                        <ModalDrawer
                          mode="modal"
                          title="安装客户端更新"
                          onClose={() => setConfirming(false)}
                          footer={
                            <>
                              <OpticalButton onClick={() => setConfirming(false)}>
                                取消
                              </OpticalButton>
                              <OpticalButton onClick={() => void launch()}>
                                确认启动安装程序
                              </OpticalButton>
                            </>
                          }
                        >
                          <div className="stack">
                            <strong>Astelume_{update.version}_x64-setup.exe</strong>
                            <code>{installer.sha256}</code>
                            {signature.status === 'unsigned' ? (
                              <p role="alert" className="signal">
                                此安装包未签名，无法验证发布者身份。请仅在信任来源时继续。
                              </p>
                            ) : (
                              <p>
                                Windows · {signatureLabel} ·{' '}
                                <bdi>{signature.publisher || '未提供发布者名称'}</bdi>
                              </p>
                            )}
                            <p>请先保存工作。确认后将再次验证文件并启动安装程序。</p>
                          </div>
                        </ModalDrawer>
                      )}
                    </div>
                  )}
                </>
              )}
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
