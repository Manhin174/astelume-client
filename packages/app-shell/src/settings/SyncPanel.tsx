import { OpticalCheckbox } from '@astelume/ui-kit'
import { useEffect, useRef, useState } from 'react'
import { Download, FileLock2, LockKeyhole, Upload } from 'lucide-react'
import { ModalDrawer, OpticalButton, StatusPill } from '@astelume/ui-kit'
import {
  encryptSync,
  decryptSync,
  maxEnvelopeBytes,
  mergeSync,
  type SyncRecord,
  type SyncChoice,
  type SyncSnapshot,
  type PortableAppearance,
} from '@astelume/core-sdk'
import {
  captureWorkspace,
  reviewSync,
  applySync,
  syncDevice,
  HttpsSync,
  HubVault,
  hubWebAvailable,
  scopedSyncToken,
  applyPreference,
  preferenceCopies,
  modelPreferenceKey,
  instructionsKey,
  type SyncReview,
  type SyncWorkspace,
} from '@astelume/platform-bridge'
import { useShell } from '../context'
import { useAppearanceSettings } from '../appearance'
import { SectionTitle } from '../shared'
import { exportFile } from '../exportFile'
import './sync.css'

const categories = {
  favorites: '收藏模型',
  reasoning: '推理偏好',
  conversation: '会话',
  knowledge: '预设或文档',
  memory: '个人记忆',
  instructions: '自定义指令',
  appearance: '外观',
  model: '模型偏好',
}
const choices = [
  ['local', '保留本地'],
  ['remote', '采用远端'],
  ['both', '保留两份'],
] as const
const allowedError =
  /^(云端加密金库|同步端点|远端包含|请提供专用同步|无法连接到自托管|无法验证同步包|同步包无效|已合并部分记录|当前工作区已变化|本地条目损坏|本地存储不足|同步数据过大|请使用 12|请勿复用|检测到凭据|请选择有效)/
function summary(row: SyncRecord) {
  if (!row.data) return '删除标记'
  switch (row.kind) {
    case 'favorites':
      return row.data.models.join('、')
    case 'reasoning':
      return row.data.values.length + ' 个模型'
    case 'conversation':
      return row.data.title + ' · ' + row.data.messages.length + ' 条消息'
    case 'memory':
    case 'instructions':
      return row.data.text.slice(0, 160)
    case 'knowledge':
      return row.data.name + ' · ' + row.data.text.slice(0, 160)
    case 'appearance':
      return [
        row.data.theme,
        row.data.density,
        row.data.reducedTransparency ? '实色' : '透明',
      ].join(' · ')
    case 'model':
      return row.data.model + ' · ' + row.data.protocol
  }
}
function copies(ws: SyncWorkspace) {
  try {
    return preferenceCopies(localStorage, ws)
  } catch {
    return []
  }
}
export function SyncPanel() {
  const { gateway } = useShell()
  let storage: Storage | undefined
  try {
    if (globalThis.crypto?.subtle) storage = window.localStorage
  } catch {
    /* unavailable origin storage */
  }
  if (!storage)
    return (
      <section className="panel padded stack sync-panel">
        <SectionTitle title="跨设备端到端加密同步" icon={FileLock2} />
        <p>请在使用 HTTPS 的安全上下文或桌面端启用本地存储和 WebCrypto。当前环境不支持加密同步。</p>
      </section>
    )
  return (
    <SyncControls
      key={JSON.stringify([gateway.demo, gateway.historyScope, gateway.account?.user.id])}
      storage={storage}
    />
  )
}
function SyncControls({ storage }: { storage: Storage }) {
  const { adapter, gateway } = useShell()
  const appearance = useAppearanceSettings()
  const latest = useRef(appearance)
  latest.current = appearance
  const [password, setPassword] = useState('')
  const [history, setHistory] = useState(false)
  const [endpoint, setEndpoint] = useState('')
  const [bearer, setBearer] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState<SyncReview>()
  const [decisions, setDecisions] = useState<Map<string, SyncChoice>>(new Map())
  const session = useRef<HttpsSync | undefined>(undefined)
  const cloud = useRef<HubVault>(undefined)
  const [token, setToken] = useState('')
  const [verifiedVault, setVerifiedVault] = useState(false)
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const native = adapter.runtime.startsWith('tauri-') ? adapter.hubSync : undefined
  const cloudReady = adapter.runtime.startsWith('tauri-') ? !!native : hubWebAvailable()
  const working = useRef(false)
  const mounted = useRef(true)
  const knowledge = adapter.capabilities.knowledge.service
  const scope = gateway.demo
    ? { source: 'demo' as const }
    : { source: 'live' as const, gateway: gateway.historyScope }
  const ws: SyncWorkspace = {
    db: adapter.localDb,
    knowledge: knowledge!,
    storage,
    scope,
    account: gateway.account?.user.id,
    appearance: () => latest.current.appearance,
    setAppearance: (data) => latest.current.update(data),
  }
  const [alternates, setAlternates] = useState(() => copies(ws))
  const conflicts = pending
    ? mergeSync(pending.local.records, pending.incoming.records).conflicts
    : []
  const disabled = busy || !!pending || !knowledge || password.trim().length < 12
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      cloud.current = undefined
      session.current = undefined
    }
  }, [])
  function reset() {
    setVerifiedVault(false)
    setConfirmRemoval(false)
    cloud.current = undefined
    session.current = undefined
    setMessage('')
    setError('')
  }
  function vault() {
    if (!cloudReady) throw new Error('云端加密金库仅在官方同源工作台或桌面端可用')
    return (cloud.current ??= new HubVault(native))
  }
  async function manageToken(action: 'store' | 'clear' | 'status') {
    if (!native || working.current) return
    working.current = true
    setBusy(true)
    reset()
    try {
      if (
        action === 'store' &&
        (!scopedSyncToken.test(token) ||
          gateway.hasCredential(token) ||
          token === password ||
          token === bearer)
      ) {
        setError('请输入独立的可撤销同步令牌，请勿复用其他凭据。')
        return
      }
      const stored = await native.token(action, action === 'store' ? token : undefined)
      setMessage(stored ? '专用同步令牌已保存在系统密钥链' : '本机未保存同步令牌')
      setToken('')
    } catch {
      setError('无法访问同步令牌，请检查系统密钥链。')
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  function server() {
    return (session.current ??= new HttpsSync(endpoint, bearer, adapter.transport))
  }
  function guard(snapshot: SyncSnapshot) {
    const known = [gateway.settings.apiKey, gateway.settings.token, bearer, password].filter(
      Boolean,
    )
    // Compare unescaped string values. JSON escaping could hide a quoted
    // passphrase or backslash-containing key in an otherwise portable note.
    function containsCredential(value: unknown): boolean {
      if (typeof value === 'string')
        return gateway.containsSecret(value) || known.some((secret) => value.includes(secret))
      return !!value && typeof value === 'object' && Object.values(value).some(containsCredential)
    }
    if (snapshot.records.some((row) => containsCredential(row.data) || containsCredential(row.id)))
      throw new Error('检测到凭据出现在正文中，请先移除后再试')
    return snapshot
  }
  async function run(action: () => Promise<void>) {
    if (working.current) return
    working.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const credentials = [gateway.settings.apiKey, gateway.settings.token].filter(Boolean)
      if (
        [password, bearer, endpoint].some(gateway.containsSecret) ||
        password === bearer ||
        scopedSyncToken.test(password.trim()) ||
        credentials.some((k) => k === password || k === bearer)
      )
        throw new Error('请勿复用推理密钥、管理授权、同步口令或同步 Bearer')
      await action()
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      setError(
        allowedError.test(msg)
          ? msg
          : '同步未完成。请保留原包，检查本地数据、空间、授权及未完成的会话。',
      )
      if (!pending) {
        session.current = undefined
        cloud.current = undefined
        setVerifiedVault(false)
      }
    } finally {
      setBusy(false)
      working.current = false
    }
  }
  async function apply(review: SyncReview, selection: Map<string, SyncChoice>) {
    if (!mounted.current) return
    const count = await applySync(ws, review, selection)
    setPending(undefined)
    setAlternates(copies(ws))
    if (count) {
      window.dispatchEvent(new Event('astelume:personal'))
      window.dispatchEvent(new Event('astelume:preferences'))
    }
    if (review.history && count) {
      window.dispatchEvent(new Event('astelume:history'))
      window.dispatchEvent(new Event('astelume:workspace-reload'))
    }
    setMessage(
      '已验证并合并 ' +
        count +
        ' 项。' +
        (review.history ? '已包含当前工作区会话。' : '未处理会话历史。'),
    )
  }
  async function receive(snapshot: SyncSnapshot) {
    if (!mounted.current) return
    const review = await reviewSync(ws, guard(snapshot), history)
    const result = mergeSync(review.local.records, review.incoming.records)
    if (!result.conflicts.length) {
      await apply(review, new Map())
      return
    }
    setDecisions(new Map())
    setPending(review)
  }
  async function download() {
    const snapshot = guard(await captureWorkspace(ws, history))
    const data = await encryptSync(snapshot, password, syncDevice(ws.storage))
    if (!mounted.current) return
    if (await exportFile(adapter, 'astelume-sync-v1.json', data, 'application/json'))
      setMessage('已导出加密同步包 · ' + snapshot.records.length + ' 项')
  }
  async function upload(file: File) {
    if (file.size > maxEnvelopeBytes || !file.size)
      throw new Error('请选择有效的同步包，最大 25 MiB')
    const data = await decryptSync(await file.text(), password)
    await receive(data)
  }
  async function push() {
    const snapshot = guard(await captureWorkspace(ws, history))
    if (!mounted.current) return
    await server().push(snapshot, password, syncDevice(ws.storage))
    setMessage('已推送加密快照 · ' + snapshot.records.length + ' 项')
  }
  const cancel = () => {
    if (busy) return
    setPending(undefined)
    reset()
    setMessage('已关闭冲突核对，保留当前本地状态。')
  }
  return (
    <section className="panel padded stack sync-panel">
      <SectionTitle title="跨设备端到端加密同步" icon={FileLock2}>
        <StatusPill tone="info">E2EE</StatusPill>
      </SectionTitle>
      <p>
        通过加密同步包在设备间合并预设、知识库、指令、记忆、收藏、外观和推理偏好，无需官方账号。
      </p>
      <label className="sync-history">
        <OpticalCheckbox
          checked={history}
          disabled={busy || !!pending}
          onChange={(isChecked) => {
            setHistory(isChecked)
            reset()
          }}
        />
        同步当前工作区会话历史
      </label>
      <small>
        仅导入到此工作区。会话交换当前版本正文、分支关系与基础设置。附件、其他版本、项目、分组、协作配置、凭据、工具记录与异步任务不随包传输。冲突时可选择保留两份。自由文本请先自行检查。
      </small>
      <label className="field">
        独立同步口令
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={256}
          disabled={busy || !!pending}
          placeholder="至少 12 个字符"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value)
            reset()
          }}
        />
      </label>
      <small>
        <LockKeyhole size={13} aria-hidden /> AES-256-GCM ·
        口令仅驻留此页，遗失后无法找回。请在另一台设备输入相同口令。
      </small>
      <div className="row wrap">
        <OpticalButton onClick={() => void run(download)} disabled={disabled} variant="tint">
          <Download size={16} />
          导出加密同步包
        </OpticalButton>
        <label className="sync-file" data-disabled={disabled}>
          <Upload size={16} />
          导入加密同步包
          <input
            type="file"
            accept=".json,application/json"
            aria-label="导入加密同步包"
            disabled={disabled}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void run(() => upload(file))
            }}
          />
        </label>
      </div>
      <details className="account-access">
        <summary>Astelume 云端加密金库（零知识）</summary>
        <div className="stack">
          <p>
            仅手动操作，最多 25
            MiB。服务器只保存加密包和版本信息。首次可直接推送，已有金库请先拉取并解决冲突。
          </p>
          {native ? (
            <>
              <label className="field">
                专用同步令牌
                <input
                  type="password"
                  className="input mono"
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={busy || !!pending}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  maxLength={128}
                  placeholder="astsync_…"
                />
              </label>
              <small>
                在统一账户创建或撤销。密钥链独立保存，只用于官方金库。移除本机令牌不会在云端撤销。
              </small>
              <div className="row wrap">
                <OpticalButton
                  disabled={busy || !!pending || !token}
                  onClick={() => void manageToken('store')}
                >
                  保存到系统密钥链
                </OpticalButton>
                <OpticalButton
                  disabled={busy || !!pending}
                  onClick={() => void manageToken('status')}
                >
                  检查本机授权
                </OpticalButton>
                <OpticalButton
                  disabled={busy || !!pending}
                  onClick={() => void manageToken('clear')}
                >
                  移除本机令牌
                </OpticalButton>
              </div>
            </>
          ) : (
            <small>
              {cloudReady
                ? '使用当前统一账户的同源登录状态。同步口令始终留在本机。'
                : '请在官方同源 /client/ 工作台登录统一账户后使用。'}
            </small>
          )}
          <div className="row wrap">
            <OpticalButton
              disabled={disabled || !cloudReady || !!token}
              onClick={() =>
                void run(async () => {
                  const snapshot = await vault().pull(password)
                  setVerifiedVault(!!snapshot)
                  if (snapshot) await receive(snapshot)
                  else setMessage('云端金库为空，可首次推送加密快照。')
                })
              }
            >
              拉取云端金库并合并
            </OpticalButton>
            <OpticalButton
              variant="tint"
              disabled={disabled || !cloudReady || !!token}
              onClick={() =>
                void run(async () => {
                  const snapshot = guard(await captureWorkspace(ws, history))
                  if (!mounted.current) return
                  await vault().push(snapshot, password, syncDevice(ws.storage))
                  setVerifiedVault(true)
                  setMessage('已推送云端金库 · ' + snapshot.records.length + ' 项')
                })
              }
            >
              推送到云端金库
            </OpticalButton>
            {!native && cloudReady && verifiedVault && (
              <OpticalButton
                variant="ghost"
                disabled={disabled}
                onClick={() => setConfirmRemoval(true)}
              >
                删除云端金库
              </OpticalButton>
            )}
          </div>
        </div>
      </details>
      {confirmRemoval && (
        <ModalDrawer
          title="确认删除云端金库"
          mode="modal"
          onClose={() => setConfirmRemoval(false)}
          footer={
            <>
              <OpticalButton onClick={() => setConfirmRemoval(false)}>保留金库</OpticalButton>
              <OpticalButton
                variant="danger"
                disabled={disabled}
                onClick={() => {
                  setConfirmRemoval(false)
                  void run(async () => {
                    await vault().remove(true)
                    reset()
                    setMessage('已删除云端金库，本机数据保持不变。')
                  })
                }}
              >
                永久删除云端加密包
              </OpticalButton>
            </>
          }
        >
          <p>
            将永久删除当前统一账户的整份云端加密包，包括本次未勾选的会话。仅删除刚验证过的版本，本机内容保留。需要备份时请先导出。
          </p>
        </ModalDrawer>
      )}
      <details className="account-access">
        <summary>自托管 HTTPS 端点</summary>
        <div className="stack">
          <label className="field">
            同步端点
            <input
              className="input mono"
              type="url"
              autoComplete="off"
              spellCheck={false}
              value={endpoint}
              disabled={busy || !!pending}
              maxLength={2048}
              placeholder="https://sync.example/workspace"
              onChange={(e) => {
                setEndpoint(e.target.value)
                setBearer('')
                reset()
              }}
            />
          </label>
          <label className="field">
            专用 Bearer（可选）
            <input
              className="input mono"
              type="password"
              autoComplete="new-password"
              value={bearer}
              disabled={busy || !!pending}
              maxLength={2048}
              placeholder="仅当前页面会话内使用"
              onChange={(e) => {
                setBearer(e.target.value)
                reset()
              }}
            />
          </label>
          <small>
            仅发送加密包和专用授权。已有快照须先拉取合并，再按 ETag 推送。不会自动重试、覆盖或同步。
          </small>
          <div className="row wrap">
            <OpticalButton
              variant="tint"
              disabled={disabled || !endpoint}
              onClick={() => void run(async () => receive(await server().pull(password)))}
            >
              拉取并合并
            </OpticalButton>
            <OpticalButton disabled={disabled || !endpoint} onClick={() => void run(push)}>
              推送加密快照
            </OpticalButton>
          </div>
        </div>
      </details>
      {alternates.length > 0 && (
        <details className="account-access">
          <summary>保留的偏好副本 · {alternates.length}</summary>
          <div className="stack">
            {alternates.map((copy) => (
              <div className="stack" key={copy.kind + copy.id}>
                <code>{JSON.stringify(copy.data)}</code>
                <OpticalButton
                  disabled={busy || !!pending}
                  onClick={() => {
                    try {
                      if (copy.kind === 'appearance') {
                        if (!appearance.update(copy.data as PortableAppearance)) throw new Error()
                      } else if (copy.kind === 'instructions') {
                        localStorage.setItem(instructionsKey, JSON.stringify(copy.data))
                        window.dispatchEvent(new Event('astelume:personal'))
                      } else if (copy.kind === 'favorites' || copy.kind === 'reasoning') {
                        applyPreference(ws, copy.kind, copy.data)
                        window.dispatchEvent(new Event('astelume:preferences'))
                      } else localStorage.setItem(modelPreferenceKey, JSON.stringify(copy.data))
                      setMessage('已应用偏好副本')
                    } catch {
                      setError('本地偏好更新失败')
                    }
                  }}
                >
                  设为当前偏好
                </OpticalButton>
              </div>
            ))}
          </div>
        </details>
      )}
      {(password || bearer || token) && (
        <OpticalButton
          variant="ghost"
          disabled={busy || !!pending}
          onClick={() => {
            setPassword('')
            setToken('')
            setBearer('')
            reset()
          }}
        >
          清除本页口令和授权
        </OpticalButton>
      )}
      {(busy || message) && (
        <p role="status" className="sync-status">
          {busy ? '正在处理加密快照…' : message}
        </p>
      )}
      {error && !pending && (
        <p className="signal" role="alert">
          {error}
        </p>
      )}
      {pending && (
        <ModalDrawer title="逐条解决同步冲突" mode="modal" onClose={cancel}>
          <div className="stack sync-conflicts">
            <p>
              本地与远端有 {conflicts.length}{' '}
              项内容不同，核对后再应用。保留两份会将另一份另存为副本，遇到删除标记时保留副本并删除原
              ID。
            </p>
            {conflicts.map(({ key, local, remote }) => (
              <section key={key} className="stack">
                <h3>
                  {categories[local.kind]} · {local.id}
                </h3>
                {([local, remote] as const).map((record, i) => (
                  <div className="sync-side" key={i}>
                    <strong>
                      {i ? '远端' : '本地'} ·{' '}
                      <time className="mono">
                        {new Date(record.updatedAt).toLocaleString('zh-CN')} · r{record.revision}
                      </time>
                    </strong>
                    <p>{summary(record)}</p>
                    {record.data && (
                      <details>
                        <summary>查看完整内容</summary>
                        <pre>{JSON.stringify(record.data, null, 2)}</pre>
                      </details>
                    )}
                  </div>
                ))}
                <div className="row wrap" role="group" aria-label={'解决冲突 ' + local.id}>
                  {choices.map(([choice, label]) => (
                    <OpticalButton
                      key={choice}
                      disabled={busy}
                      aria-pressed={decisions.get(key) === choice}
                      variant={decisions.get(key) === choice ? 'tint' : 'secondary'}
                      onClick={() => setDecisions((old) => new Map(old).set(key, choice))}
                    >
                      {label}
                    </OpticalButton>
                  ))}
                </div>
              </section>
            ))}
            {error && (
              <p role="alert" className="signal">
                {error}
              </p>
            )}
            <div className="row wrap">
              <OpticalButton disabled={busy} onClick={cancel}>
                取消导入
              </OpticalButton>
              <OpticalButton
                variant="primary"
                disabled={busy || decisions.size !== conflicts.length}
                onClick={() => void run(() => apply(pending, decisions))}
              >
                应用合并
              </OpticalButton>
            </div>
          </div>
        </ModalDrawer>
      )}
    </section>
  )
}
