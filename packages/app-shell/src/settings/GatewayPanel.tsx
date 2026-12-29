import type { useGatewayEditor } from './useGatewayEditor'
import { Activity, Check, KeyRound, ShieldCheck, Trash2, UserRound } from 'lucide-react'
import { maskKey } from '@astelume/core-sdk'
import { OpticalButton } from '@astelume/ui-kit'
import { useShell } from '../context'
import { AccountLink, GatewayLink, LogoutButton } from '../GatewayActions'
import { GatewayNetPlan } from '../network/NetPlan'
import { DiagnosticResult, GatewayHealth, SectionTitle } from '../shared'
import ProfilePicker from './ProfilePicker'
import type { SettingsFilter } from './settingsIndex'

type Editor = ReturnType<typeof useGatewayEditor>

export function GatewayPanel({
  editor,
  filter: { row },
}: {
  editor: Editor
  filter: SettingsFilter
}) {
  const { adapter, gateway } = useShell()
  const { settings, account, session } = gateway
  const protection = adapter.secureStore.protection
  const {
    baseUrl,
    setBaseUrl,
    apiKey,
    setApiKey,
    token,
    setToken,
    userId,
    setUserId,
    removeKey,
    setRemoveKey,
    removeToken,
    setRemoveToken,
    changed,
    running,
    saving,
    error,
    save,
  } = editor
  return (
    <section className="panel padded stack settings-gateway">
      <SectionTitle title="网关与账号" icon={KeyRound}>
        <GatewayHealth />
      </SectionTitle>
      <div {...row('account')} className="settings-account spread wrap">
        <div>
          <h3 className="row">
            <UserRound size={16} />
            {account ? account.user.display_name || account.user.username : '中转站账号'}
          </h3>
          <small>
            {account
              ? '已同源登录 · ' + account.user.group
              : session.status === 'checking'
                ? '正在同步账号…'
                : session.status === 'error'
                  ? '账号同步失败'
                  : session.status === 'anonymous'
                    ? '未登录 · 在中转站登录后可同步账号与密钥。'
                    : '当前使用独立网关设置，登录与退出可在中转站控制台管理。'}
          </small>
        </div>
        <div className="row wrap">
          {session.status === 'anonymous' && (
            <a className="link" href="/sign-in?redirect=%2Fclient%2F">
              登录
            </a>
          )}
          {session.status === 'error' && (
            <OpticalButton onClick={() => void gateway.refreshSession()}>重新同步</OpticalButton>
          )}
          <AccountLink className="link" />
          <GatewayLink className="link" />
          <LogoutButton />
        </div>
      </div>
      <div {...row('netPlan')}>
        <GatewayNetPlan />
      </div>
      <div {...row('profiles')}>
        <ProfilePicker busy={saving || running} />
      </div>
      <div {...row('credentials')} className="stack">
        <h3>当前网关 · {gateway.profileName}</h3>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
          className="stack"
          autoComplete="off"
        >
          {gateway.customDetails ? (
            <>
              <p className="subtle">
                {gateway.settings.baseUrl} · {gateway.customDetails.protocol} ·{' '}
                {gateway.customDetails.vision ? '支持视觉' : '文本模型'}
              </p>
              <p className="mono">{gateway.customDetails.models.join(' · ')}</p>
              <label className="field">
                替换当前网关密钥
                <input
                  className="input mono"
                  type="password"
                  autoComplete="new-password"
                  value={apiKey}
                  disabled={saving || running}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={
                    gateway.customDetails.authorized ? '已保存 · 输入新密钥替换' : '本地网关可留空'
                  }
                />
              </label>
              <small>只能使用当前档案的独立密钥。更换后将保留此网关的历史。</small>
            </>
          ) : (
            <>
              <label className="field">
                <span>网关地址 · Base URL</span>
                <input
                  type="url"
                  className="input mono"
                  required
                  disabled={running || saving || adapter.transport.supportsSession}
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://astelume.cc.cd"
                />
              </label>
              {changed && (
                <p className="notice caution">
                  切换网关会移除原有凭据。仅在确认新地址可信后输入新密钥。
                </p>
              )}
              <div className="field">
                <label htmlFor="api-key">推理密钥 · API Key</label>
                <div className="input-wrap">
                  <input
                    id="api-key"
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    className="mono"
                    value={apiKey}
                    disabled={saving || running}
                    placeholder={
                      !changed && settings.apiKey && !removeKey ? maskKey(settings.apiKey) : 'sk-…'
                    }
                    onChange={(e) => {
                      setApiKey(e.target.value)
                      setRemoveKey(false)
                    }}
                  />
                  {!changed && settings.apiKey && !removeKey && (
                    <button
                      type="button"
                      aria-label="移除推理密钥"
                      onClick={() => {
                        setRemoveKey(true)
                        setApiKey('')
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
                <small>
                  {removeKey
                    ? '保存后将移除密钥并切换至本地演示。'
                    : settings.apiKey && !changed
                      ? '留空保留已保存的密钥。'
                      : '保存后可发起真实推理，费用按网关用量计算。'}
                </small>
              </div>
              <details className="account-access" open={Boolean(settings.token)}>
                <summary>
                  账号管理授权 <span className="subtle">可选 · 余额与密钥管理</span>
                </summary>
                <div className="stack">
                  <label className="field">
                    <span>用户 ID</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      className="input mono"
                      value={userId}
                      disabled={saving}
                      onChange={(e) => setUserId(e.target.value)}
                      placeholder="数字用户 ID"
                    />
                  </label>
                  <div className="field">
                    <label htmlFor="access-token">账号访问令牌</label>
                    <div className="input-wrap">
                      <input
                        id="access-token"
                        className="mono"
                        disabled={saving}
                        type="password"
                        autoComplete="new-password"
                        value={token}
                        placeholder={
                          settings.token && !changed && !removeToken
                            ? '已保存 · 留空保留'
                            : '仅用于账号管理接口'
                        }
                        onChange={(e) => {
                          setToken(e.target.value)
                          setRemoveToken(false)
                        }}
                      />
                      {settings.token && !changed && !removeToken && (
                        <button
                          aria-label="移除账号授权"
                          type="button"
                          onClick={() => {
                            setRemoveToken(true)
                            setToken('')
                            setUserId('')
                          }}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </details>
            </>
          )}
          {error && (
            <p role="alert" className="signal">
              {error}
            </p>
          )}
          <OpticalButton
            variant="primary"
            type="submit"
            disabled={saving || running || (gateway.custom && !apiKey.trim())}
          >
            <Check size={16} />
            {saving ? '正在保存…' : '保存设置'}
          </OpticalButton>
        </form>
        <div className="notice storage-info">
          <ShieldCheck size={18} />
          <span>
            {protection === 'memory'
              ? '当前环境不支持安全持久化，手动凭据仅在此窗口有效。'
              : protection === 'os'
                ? '手动密钥与账号访问令牌由系统密钥链保护。'
                : '浏览器使用 WebCrypto AES-GCM 加密手动凭据。同源脚本仍可访问，请仅在可信设备使用。'}
            {account && '同源登录凭据仅驻留内存。'}
          </span>
        </div>
      </div>
    </section>
  )
}

export function ConnectionPanel({ editor }: { editor: Editor }) {
  const { gateway } = useShell()
  const { running, saving, diagnose, probeError, result } = editor
  return (
    <section className="panel padded stack diagnostics">
      <SectionTitle title="连通性诊断" icon={Activity} />
      <p className="subtle">
        {gateway.custom
          ? '检查当前独立网关的已保存配置。'
          : '检查「网关与账号」中的地址与推理密钥，包含未保存的编辑。'}
        仅请求 <code>/api/status</code>，有密钥时额外检查 <code>/v1/models</code> 鉴权。
        不会发送提示词或产生推理费用。连接失败时请检查网络与代理设置。
      </p>
      <OpticalButton onClick={() => void diagnose()} disabled={running || saving}>
        <Activity size={16} />
        {running ? '检测中…' : '运行无计费检测'}
      </OpticalButton>
      {probeError && (
        <p role="alert" className="signal">
          {probeError}
        </p>
      )}
      {result && <DiagnosticResult result={result} />}
    </section>
  )
}
