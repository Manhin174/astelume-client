import { useRef, useState } from 'react'
import { FileLock2, FileInput, ShieldCheck } from 'lucide-react'
import { ModalDrawer, OpticalButton, StatusPill } from '@astelume/ui-kit'
import { inspectMcp, type McpCatalog, type McpServer } from '@astelume/core-sdk'
import { decryptMcpBackup, encryptMcpBackup } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { exportFile } from '../exportFile'
import { SectionTitle } from '../shared'

export function LocalFile({ onRead }: { onRead: (data: McpCatalog | undefined) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <section className="panel padded stack">
      <SectionTitle title="本地配置预览" icon={FileInput}>
        <StatusPill>浏览器</StatusPill>
      </SectionTitle>
      <p>
        选择含有 <code>mcpServers</code> 的 JSON 或含有 <code>mcp_servers</code> 的 TOML
        文件。仅在本页解析，最大 2 MiB。
      </p>
      <div className="row wrap">
        <label className="file-choose">
          {busy ? '正在读取' : '选择配置文件'}
          <input
            type="file"
            accept=".json,.toml"
            disabled={busy}
            onChange={async (e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (!file) return
              setError('')
              setBusy(true)
              onRead(undefined)
              try {
                if (file.size > 2 * 1024 * 1024) throw new Error()
                const input = await file.text()
                const doc = file.name.toLowerCase().endsWith('.toml')
                  ? (await import('smol-toml')).parse(input)
                  : JSON.parse(input)
                onRead(inspectMcp(doc))
              } catch {
                setError('读取失败，请检查文件大小与配置结构。')
              } finally {
                setBusy(false)
              }
            }}
          />
        </label>
        <OpticalButton
          disabled={busy}
          variant="ghost"
          onClick={() => {
            onRead(undefined)
            setError('')
          }}
        >
          清空预览
        </OpticalButton>
      </div>
      <small>本页无权扫描本机目录、改写第三方配置或连通测试。请在桌面端管理客户端。</small>
      {error && (
        <p className="signal" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

export function ServerMeta({ row }: { row: McpServer }) {
  return (
    <div className="stack mcp-summary">
      <div className="row wrap">
        <strong>{row.name}</strong>
        <span className="tag">
          {row.transport === 'unsupported'
            ? '未识别或受保护'
            : row.transport === 'loopback'
              ? '本机回环'
              : row.transport}
        </span>
      </div>
      {row.endpoint && <code>{row.endpoint}</code>}
      {row.transport === 'stdio' && <span>启动命令已隐藏 · {row.argsCount} 个参数</span>}
      {row.envKeys.length > 0 && (
        <div className="row wrap">
          {row.envKeys.map((k) => (
            <code key={k} className="tag">
              {k} ····
            </code>
          ))}
        </div>
      )}
      {row.protected && <small>仅展示元数据，敏感字段和启动参数不会导出。</small>}
    </div>
  )
}

export function Portable({
  catalog,
  restore,
  locked,
}: {
  catalog?: McpCatalog
  restore?: (row: McpServer) => void
  locked: boolean
}) {
  const password = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<McpCatalog>()
  const [chosen, setChosen] = useState<McpServer>()
  const { adapter, notify } = useShell()
  const ready = !!globalThis.crypto?.subtle
  const web = !adapter.capabilities.mcp.service
  function phrase() {
    const value = password.current?.value ?? ''
    if (password.current) password.current.value = ''
    if (value.trim().length < 12) {
      setError('请先输入至少 12 个字符的备份口令。')
      return
    }
    setError('')
    return value
  }
  return (
    <section className="panel padded stack">
      <SectionTitle title="加密备份包" icon={FileLock2}>
        <span className="tag mono">AES-256-GCM</span>
      </SectionTitle>
      <p>
        备份脱敏后的服务清单。可恢复无凭据的 HTTPS
        服务。含密钥或脚本的条目仅供核对，原始配置需用桌面端本机快照恢复。
      </p>
      <label className="field">
        备份口令
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          placeholder="至少 12 个字符，请自行妥善保管"
          minLength={12}
          maxLength={256}
          ref={password}
          disabled={!ready || busy}
        />
      </label>
      <div className="row wrap">
        <OpticalButton
          variant="tint"
          disabled={!catalog || !ready || busy || locked}
          onClick={async () => {
            const pass = phrase()
            if (!catalog || !pass) return
            setBusy(true)
            try {
              const content = await encryptMcpBackup(catalog, pass)
              if (
                await exportFile(
                  adapter,
                  'astelume-mcp.encrypted.json',
                  content,
                  'application/json',
                )
              )
                notify('已导出加密的脱敏配置')
            } catch {
              setError('未能生成备份包，请检查配置及保存位置。')
            } finally {
              setBusy(false)
            }
          }}
        >
          加密导出
        </OpticalButton>
        <label className="file-choose">
          验证并导入
          <input
            type="file"
            accept=".json"
            disabled={!ready || busy || locked}
            onChange={async (e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (!file) return
              setPreview(undefined)
              const pass = phrase()
              if (!pass) return
              setBusy(true)
              try {
                if (file.size > 1_048_576) throw new Error()
                setPreview(await decryptMcpBackup(await file.text(), pass))
              } catch {
                setError('备份验证失败，请检查口令和文件完整性。')
              } finally {
                setBusy(false)
              }
            }}
          />
        </label>
      </div>
      {busy && <p role="status">正在处理本地备份…</p>}
      {!ready && <p className="signal">需要支持 WebCrypto 的安全上下文。</p>}
      {error && (
        <p className="signal" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <div className="utility-result">
          <div className="spread wrap">
            <span className="row">
              <ShieldCheck size={16} />
              备份验证通过 · {preview.servers.length} 项
            </span>
            <OpticalButton variant="ghost" onClick={() => setPreview(undefined)}>
              关闭预览
            </OpticalButton>
          </div>
          <p className="subtle">
            {web
              ? '选择一项生成可恢复的 JSON 配置文件。'
              : '选择一项添加到当前客户端，已有同名服务将被保留。'}
          </p>
          {preview.servers.map((row) => (
            <div key={row.name} className="stack mcp-recovered">
              <ServerMeta row={row} />
              {!row.protected && row.endpoint && (
                <div>
                  <OpticalButton
                    disabled={
                      locked ||
                      (!web && (!restore || catalog?.servers.some((v) => v.name === row.name)))
                    }
                    onClick={() => (web ? setChosen(row) : restore?.(row))}
                  >
                    恢复 {row.name}
                  </OpticalButton>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {chosen && (
        <ModalDrawer
          mode="modal"
          title="恢复服务配置"
          onClose={() => setChosen(undefined)}
          footer={
            <>
              <OpticalButton onClick={() => setChosen(undefined)}>取消</OpticalButton>
              <OpticalButton
                variant="primary"
                onClick={async () => {
                  const data = {
                    mcpServers: { [chosen.name]: { type: 'http', url: chosen.endpoint } },
                  }
                  try {
                    await exportFile(
                      adapter,
                      'mcp-restored.json',
                      JSON.stringify(data, null, 2),
                      'application/json',
                    )
                    setChosen(undefined)
                  } catch {
                    setError('下载失败，请检查浏览器设置。')
                  }
                }}
              >
                下载配置文件
              </OpticalButton>
            </>
          }
        >
          <div className="stack">
            <ServerMeta row={chosen} />
            <p>下载仅含这一项的 JSON 文件，不改动本机配置。导入第三方工具前请核对域名。</p>
          </div>
        </ModalDrawer>
      )}
    </section>
  )
}
