import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArchiveRestore,
  Braces,
  Check,
  ChevronRight,
  CircleCheck,
  ClipboardCopy,
  Code2,
  FileCode2,
  History,
  KeyRound,
  Laptop,
  RefreshCw,
  ShieldCheck,
  Terminal,
  TerminalSquare,
  TriangleAlert,
} from 'lucide-react'
import {
  maskKey,
  catalogGroups,
  safeGroup,
  protocolNames,
  TOOLS,
  toolDefinition,
  type Backup,
  type ConfigPreview,
  type LocalTool,
  type ProbeResult,
  type ScriptShell,
  type ToolConfig,
  type ToolId,
  type ToolState,
} from '@astelume/core-sdk'
import { ModalDrawer, OpticalButton, SegmentedPill, StatusPill, type Tone } from '@astelume/ui-kit'
import { useShell } from '../context'
import { Busy, DiagnosticResult, Empty, PageHeading, SectionTitle, SelectField } from '../shared'
import { primaryKey } from '../gateway'
import { ToolKey } from './ToolKey'
import { groupOption } from '../models/prices'
import { ConnectionGuides } from './ConnectionGuides'
import { bindCommand } from './command'
import './connect.css'

const badges: Record<ToolState, [Tone, string]> = {
  manual: ['neutral', '手动接入'],
  missing: ['neutral', '未检测到'],
  configured: ['positive', '已配置'],
  detected: ['info', '已检测'],
  invalid: ['caution', '需检查'],
}
const icons = {
  claude: Terminal,
  codex: TerminalSquare,
  cursor: Code2,
  cline: Code2,
  cherry: Braces,
  opencode: FileCode2,
}
const errorText = (err: unknown) =>
  typeof err === 'string' && /^[\u4e00-\u9fa5，。、 A-Za-z]+$/.test(err)
    ? err
    : '无法完成操作，请检查目标文件、密钥与授权'

export function ConnectHub() {
  const { adapter, wallet, gateway, notify, openDestination, selectedKey } = useShell()
  const bridge = adapter.toolIntegrator
  const desktop = adapter.capabilities.tools.state === 'available'
  const [tools, setTools] = useState<LocalTool[]>(() =>
    TOOLS.map((t) => ({ ...t, state: 'manual' })),
  )
  const [scanning, setScanning] = useState(true)
  const scanId = useRef(0)
  const [selected, setSelected] = useState<ToolId>('claude')
  const [history, setHistory] = useState<Backup[]>()
  const [restore, setRestore] = useState<Backup>()
  const [shell, setShell] = useState<ScriptShell>('powershell')
  const [key, setKey] = useState(selectedKey?.id ?? (gateway.settings.apiKey ? primaryKey : ''))
  const [manualGroup, setGroup] = useState(selectedKey?.group ?? '')
  const [result, setResult] = useState<ProbeResult>()
  const [preview, setPreview] = useState<ConfigPreview & { revision?: string }>()
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const issued = gateway.issuedTool(selected)
  const [unlock, setUnlock] = useState<{ id: number; code: string }>()
  const tool = toolDefinition(selected)
  const editor = selected === 'cursor' || selected === 'cline'
  const handoff = selected === 'cherry' || editor
  const keys = (wallet.ledger?.keys ?? []).filter(
    (k) => k.status === 'active' && (!gateway.settings.apiKey || k.source === 'live'),
  )
  const selectedAccount = keys.find((k) => k.id === key)
  const keyValue =
    key === primaryKey && gateway.settings.apiKey
      ? primaryKey
      : (selectedAccount?.id ?? keys[0]?.id ?? '')
  const accountKey = issued ? undefined : keys.find((k) => k.id === keyValue)
  const keyId = issued
    ? 'token.' + issued.id
    : accountKey?.source === 'live'
      ? 'token.' + accountKey.id
      : primaryKey
  const choices = [
    ...(gateway.settings.apiKey
      ? [{ value: primaryKey, label: '工作台 · ' + maskKey(gateway.settings.apiKey) }]
      : []),
    ...keys.map((k) => ({ value: k.id, label: k.name + ' · ' + k.masked })),
  ]
  const hasKey = Boolean(
    issued || accountKey?.source === 'live' || (keyValue === primaryKey && gateway.settings.apiKey),
  )
  const catalog = catalogGroups(
    gateway.routingCatalog,
    gateway.account,
    keys.map((k) => k.group),
  )
  const hasWarning = catalog.some((g) => !safeGroup(g))
  const groups = [
    ...catalog,
    { name: 'auto', ratio: null, description: '按网关密钥路由', cautionGroup: hasWarning },
  ]
  const safe = groups.filter(safeGroup)
  const group =
    issued?.group ??
    safe.find((g) => g.name === manualGroup)?.name ??
    safe.find((g) => g.name === accountKey?.group)?.name ??
    safe.find((g) => g.name === wallet.ledger?.group)?.name ??
    safe[0]?.name ??
    ''
  const config: ToolConfig = { tool: selected, baseUrl: gateway.settings.baseUrl, keyId, group }

  const rescan = useCallback(
    async (manual = false) => {
      const request = ++scanId.current
      setScanning(true)
      setResult(undefined)
      try {
        const snapshot = await bridge.scanTools({ baseUrl: gateway.settings.baseUrl, keyId })
        if (request !== scanId.current) return
        setTools(snapshot)
        if (manual)
          notify(desktop ? '已重新扫描本机配置' : '已刷新工具模板，当前平台无法读取本机配置')
      } catch {
        if (request === scanId.current) notify('扫描失败，请检查本地访问权限')
      } finally {
        if (request === scanId.current) setScanning(false)
      }
    },
    [bridge, notify, desktop, gateway.settings.baseUrl, keyId],
  )
  useEffect(() => {
    void rescan()
    return () => {
      scanId.current++
    }
  }, [rescan])
  useEffect(
    () => setUnlock(undefined),
    [selected, keyId, issued?.id, gateway.account?.user.id, shell],
  )
  useEffect(() => {
    setResult(undefined)
  }, [selected, gateway.settings.baseUrl, keyId, group])
  useEffect(() => {
    let active = true
    setError('')
    setPreview(undefined)
    void bridge
      .previewPatch({ tool: selected, baseUrl: gateway.settings.baseUrl, keyId, group })
      .then((data) => {
        if (active) setPreview(data)
      })
      .catch((err) => {
        if (active) setError(errorText(err))
      })
    return () => {
      active = false
    }
  }, [selected, bridge, gateway.settings.baseUrl, keyId, group, tools])
  async function run(operation: () => Promise<void>) {
    if (working) return
    setWorking(true)
    try {
      await operation()
    } catch (err) {
      notify(errorText(err))
    } finally {
      setWorking(false)
    }
  }
  async function secret() {
    if (issued) {
      const value = issued.read()
      if (!value) throw new Error()
      return value
    }
    if (accountKey?.source === 'live') return wallet.resolve(accountKey)
    return gateway.settings.apiKey || undefined
  }
  async function probe() {
    setResult(await adapter.gatewayProbe(config.baseUrl, await secret()))
  }
  async function apply() {
    if (desktop && !hasKey) {
      openDestination({ page: 'settings', section: 'gateway' })
      return
    }
    const apiKey = desktop ? await secret() : undefined
    if (desktop && apiKey && (accountKey || issued) && preview?.credential === 'keyring')
      await adapter.secureStore.setSecret(
        keyId,
        JSON.stringify({
          baseUrl: config.baseUrl,
          userId: issued ? String(gateway.account!.user.id) : gateway.settings.userId,
          apiKey,
        }),
      )
    const patch = await bridge.applyPatchWithBackup(config, shell, preview?.revision)
    if (patch.kind === 'script') {
      if (issued && !handoff) {
        const secret = issued.read()
        if (!secret) throw new Error()
        const bound = await bindCommand(patch.script, shell, secret)
        if (!issued.read()) throw new Error()
        await adapter.shell.copyText(bound.script)
        setUnlock({ id: issued.id, code: bound.code })
        notify('已复制加密脚本，在终端运行后请复制解锁码')
        return
      }
      await adapter.shell.copyText(patch.script)
      notify('已复制 ' + (shell === 'bash' ? 'Bash' : 'PowerShell') + ' 脚本，请在本机核对后运行')
    } else {
      notify('已备份并写入配置')
      await rescan()
      setResult(await adapter.gatewayProbe(config.baseUrl, apiKey))
    }
  }
  function pickGroup(value: string) {
    setGroup(value)
    const match = keys.find((k) => k.group === value)
    if (match) setKey(match.id)
  }
  async function rollback() {
    if (!restore) return
    await adapter.toolIntegrator.rollbackBackup(restore.id)
    await rescan()
    setRestore(undefined)
    setHistory(undefined)
    notify('已恢复所选备份，原文件已再次备份')
  }
  return (
    <>
      <PageHeading
        title="一键接入中心"
        meta={
          <span className="runtime-indicator">
            <Laptop size={15} />
            {desktop ? '桌面客户端' : adapter.runtime === 'tauri-android' ? 'Android' : 'Web / PWA'}
          </span>
        }
      >
        <OpticalButton
          variant="secondary"
          onClick={() => void run(async () => setHistory(await bridge.listBackups()))}
        >
          <History size={16} />
          备份历史
        </OpticalButton>
      </PageHeading>
      <div className="connect-split">
        <section className="panel padded tool-panel">
          <SectionTitle title="本地工具" icon={TerminalSquare}>
            <OpticalButton
              variant="ghost"
              disabled={scanning || working}
              onClick={() => void rescan(true)}
            >
              <RefreshCw size={15} className={scanning ? 'spin' : ''} />
              重新扫描
            </OpticalButton>
          </SectionTitle>
          <div className="tool-list">
            {tools
              .filter((t) => t.id !== 'cline')
              .map((t) => {
                const Icon = icons[t.id]
                const target =
                  t.id === 'cursor' && selected === 'cline'
                    ? (tools.find((item) => item.id === 'cline') ?? t)
                    : t
                const [tone, label] = badges[target.state]
                const active = t.id === selected || (editor && t.id === 'cursor')
                return (
                  <button
                    type="button"
                    key={t.id}
                    aria-pressed={active}
                    disabled={working}
                    onClick={() => setSelected(t.id)}
                  >
                    <span className="tool-icon">
                      <Icon size={20} />
                    </span>
                    <span className="tool-info">
                      <span className="row wrap">
                        <strong>{t.name}</strong>
                        <StatusPill tone={tone} dot>
                          {target.state === 'configured' &&
                          ['cherry', 'cursor', 'cline'].includes(target.id)
                            ? '已生成参数'
                            : label}
                        </StatusPill>
                      </span>
                      <code>{active ? tool.path : t.path}</code>
                      <span className="tag">{protocolNames[t.protocol]}</span>
                    </span>
                    <ChevronRight size={17} />
                  </button>
                )
              })}
          </div>
          <p className="tool-caption">
            {desktop
              ? '仅检查支持的工具目录、命令路径与配置文件。'
              : '当前平台仅提供配置模板。浏览器与移动端无法扫描电脑文件。'}
          </p>
        </section>
        <section className="panel padded connect-details">
          <SectionTitle title={tool.name + ' 接入配置'} icon={KeyRound}>
            <span className="tag">{protocolNames[tool.protocol]}</span>
          </SectionTitle>
          <div className="stack">
            {editor && (
              <div className="field">
                <span>目标客户端</span>
                <SegmentedPill<ToolId>
                  label="目标客户端"
                  value={selected}
                  onChange={setSelected}
                  options={[
                    { label: 'Cursor', value: 'cursor', disabled: working },
                    { label: 'Cline', value: 'cline', disabled: working },
                  ]}
                />
              </div>
            )}
            <ToolKey
              key={selected + '-' + gateway.account?.user.id}
              tool={selected}
              disabled={working}
            />
            {!issued && (
              <div className="key-choices">
                <div className="field">
                  <span>API 密钥</span>
                  {choices.length ? (
                    <SelectField
                      label="API 密钥"
                      options={choices}
                      value={keyValue}
                      disabled={working}
                      onChange={(id) => {
                        setKey(id)
                        setGroup(keys.find((k) => k.id === id)?.group ?? '')
                      }}
                    />
                  ) : (
                    <OpticalButton
                      onClick={() => openDestination({ page: 'settings', section: 'gateway' })}
                      variant="tint"
                    >
                      配置 API Key
                    </OpticalButton>
                  )}
                </div>
                <div className="field">
                  <span>分组</span>
                  <SelectField
                    value={group}
                    options={groups.map((g) => ({ ...groupOption(g), disabled: !safeGroup(g) }))}
                    label="分组"
                    onChange={pickGroup}
                    disabled={working}
                  />
                </div>
              </div>
            )}
            {!issued && (
              <p className="subtle">
                {accountKey?.source === 'demo' ? '演示密钥仅用于预览。' : ''}{' '}
                分组用于匹配密钥，实际计费以网关绑定为准。
                {accountKey && accountKey.group !== group && (
                  <strong className="signal"> 当前密钥属于 {accountKey.group} 组。</strong>
                )}
              </p>
            )}
            <div className="config-preview">
              <header>
                <div className="row">
                  <FileCode2 size={16} />
                  <strong>配置差异</strong>
                  <span>Config Diff</span>
                </div>
                {!desktop && <span className="preview-template">模板预览</span>}
              </header>
              <div className="diff-body">
                <code className="diff-path">{tool.path}</code>
                {error ? (
                  <span className="signal">{error}</span>
                ) : preview ? (
                  <pre role="group" aria-label="配置差异预览">
                    {preview.lines.map((line, i) => (
                      <span key={i} data-change={line[0]}>
                        {line}
                      </span>
                    ))}
                  </pre>
                ) : (
                  <Busy text="生成预览" />
                )}
              </div>
            </div>
            <ul className="safety-list">
              <li>
                <CircleCheck size={16} />
                仅修改网关字段，保留现有 MCP 与插件配置
              </li>
              <li>
                <ShieldCheck size={16} />
                {desktop ? '加密备份' : '本机原文件备份'} · 校验 SHA-256，使用临时文件原子替换
              </li>
              <li>
                <Check size={16} />
                {selected === 'cline'
                  ? '注册到 Cline 默认模型目录，请重启后在客户端内选择模型并填写密钥。'
                  : handoff
                    ? '生成本地服务商配置文件，请在客户端内填写地址和密钥。'
                    : issued && !desktop
                      ? '已将所选密钥加密填入脚本。核对脚本并在终端运行，按提示粘贴解锁码，密钥只用于当前终端会话。'
                      : desktop && preview?.credential === 'keyring'
                        ? '启动工具时由 Astelume 从系统密钥链提供密钥，配置中不含明文。'
                        : '密钥不写入配置。启动工具前，请为当前会话设置 ASTELUME_API_KEY。'}
              </li>
            </ul>
            {!desktop && (
              <div className="spread script-options">
                <small>
                  运行环境 · Python 3.11+
                  {selected === 'claude' || (issued && !handoff) ? ' / Node.js' : ''}
                </small>
                <SegmentedPill
                  label="脚本类型"
                  value={shell}
                  onChange={setShell}
                  options={[
                    { value: 'powershell', label: 'PowerShell' },
                    { value: 'bash', label: 'Bash' },
                  ]}
                />
              </div>
            )}
            <div className="connect-actions">
              <OpticalButton
                variant="primary"
                disabled={
                  working ||
                  !preview ||
                  !group ||
                  (desktop && !preview.changed) ||
                  Boolean(accountKey && accountKey.group !== group)
                }
                onClick={() => void run(apply)}
              >
                {desktop ? <ArchiveRestore size={17} /> : <ClipboardCopy size={17} />}
                {desktop
                  ? preview && !preview.changed
                    ? '配置已是最新'
                    : !hasKey
                      ? '先配置 API Key'
                      : '备份并一键写入配置'
                  : issued && !handoff
                    ? '复制加密接入脚本'
                    : '复制安全备份写入脚本'}
              </OpticalButton>
              <OpticalButton disabled={working} onClick={() => void run(probe)}>
                <Activity size={16} />
                连通性测试
              </OpticalButton>
            </div>
            {issued && unlock?.id === issued.id && (
              <div className="notice stack">
                <p>
                  先运行本次脚本，出现解锁提示时再粘贴解锁码。请勿分享脚本或解锁码，请及时清理剪贴板历史。
                </p>
                <OpticalButton
                  disabled={working}
                  onClick={() =>
                    void run(async () => {
                      if (!issued.read()) throw new Error()
                      await adapter.shell.copyText(unlock.code)
                      notify('已复制解锁码，请粘贴到隐藏输入框')
                    })
                  }
                >
                  复制本次解锁码
                </OpticalButton>
              </div>
            )}
            {result && <DiagnosticResult result={result} />}
            {handoff && (
              <button
                type="button"
                className="link credential-copy"
                onClick={() =>
                  void run(async () => {
                    await adapter.shell.copyText(config.baseUrl + '/v1')
                    notify('已复制 OpenAI 兼容地址')
                  })
                }
              >
                复制服务商地址
              </button>
            )}
            {hasKey && (
              <button
                className="link credential-copy"
                type="button"
                onClick={() =>
                  void run(async () => {
                    const value = await secret()
                    if (value) {
                      await adapter.shell.copyText(value)
                      notify('已复制密钥，请及时清理剪贴板')
                    }
                  })
                }
              >
                单独复制所选密钥
              </button>
            )}
          </div>
        </section>
      </div>
      <ConnectionGuides />
      {history && (
        <ModalDrawer
          title="备份历史"
          onClose={() => {
            setRestore(undefined)
            setHistory(undefined)
          }}
          footer={
            restore && (
              <>
                <OpticalButton disabled={working} onClick={() => setRestore(undefined)}>
                  取消
                </OpticalButton>
                <OpticalButton
                  variant="primary"
                  disabled={working}
                  onClick={() => void run(rollback)}
                >
                  确认恢复
                </OpticalButton>
              </>
            )
          }
        >
          {!desktop ? (
            <div className="notice">
              脚本在配置文件旁创建带时间戳的 <code>.bak</code> 备份和 <code>.sha256</code>{' '}
              校验文件。请核对摘要后将备份恢复到原路径。
              脚本备份不加密，检测到常见明文凭据时会停止，请改用桌面端。首次创建时会生成{' '}
              <code>.absent</code> 标记，恢复时移除新建的配置即可。此页面无法读取本机文件。
            </div>
          ) : !history.length ? (
            <Empty>尚无本机备份</Empty>
          ) : restore ? (
            <div className="stack">
              <TriangleAlert size={20} />
              <p>
                确认将 {toolDefinition(restore.tool).name} 恢复到{' '}
                {new Date(restore.createdAt).toLocaleString('zh-CN')} 的状态？当前文件会先备份。
              </p>
              {!restore.existed && <p>该时间点还没有配置文件，恢复将移除现有文件。</p>}
            </div>
          ) : (
            <div className="stack">
              {history.map((row) => (
                <div className="backup-row" key={row.id}>
                  <div className="spread">
                    <strong>{toolDefinition(row.tool).name}</strong>
                    <OpticalButton onClick={() => setRestore(row)}>回滚备份</OpticalButton>
                  </div>
                  <time>{new Date(row.createdAt).toLocaleString('zh-CN')}</time>
                  <code>SHA-256 · {row.checksum}</code>
                </div>
              ))}
            </div>
          )}
        </ModalDrawer>
      )}
    </>
  )
}
