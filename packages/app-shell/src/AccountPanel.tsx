import { lazy } from 'react'
import { ArrowUpRight, KeyRound, RefreshCw, UserRound } from 'lucide-react'
import { activeToken } from '@astelume/core-sdk'
import { ModalDrawer, OpticalButton, Switch } from '@astelume/ui-kit'
import { AccountLink, GatewayLink, LogoutButton } from './GatewayActions'
import { useShell } from './context'
import { SelectField } from './shared'
import { OptionalPanel } from './OptionalPanel'
const ProfilePicker = lazy(() => import('./settings/ProfilePicker'))
const DedicatedDrawer = lazy(() =>
  import('./DedicatedKey').then((m) => ({ default: m.DedicatedDrawer })),
)
export default function AccountPanel({
  busy,
  open,
  name,
  balance,
  onClose,
}: {
  busy: boolean
  open: 'account' | 'custom'
  name?: string
  balance: string
  onClose: () => void
}) {
  const { gateway, openDestination } = useShell()
  const { session, account, dedicated, sessionPending } = gateway
  const profiles = (
    <OptionalPanel>
      <ProfilePicker busy={busy || sessionPending} close={onClose} />
    </OptionalPanel>
  )
  const demo = !gateway.custom && gateway.hasKey && (
    <div className="spread">
      本地演示模式
      <Switch
        label="本地演示模式"
        checked={gateway.demo}
        disabled={busy}
        onChange={() => gateway.toggleDemo(!gateway.demo)}
      />
    </div>
  )
  return account ? (
    <OptionalPanel close={onClose}>
      <DedicatedDrawer
        locked={busy}
        key={account.user.id + '-' + dedicated?.id}
        account={account}
        token={dedicated}
        close={onClose}
        initialCustom={open === 'custom'}
        logout={<LogoutButton />}
        controls={
          <>
            <div className="spread wrap">
              <strong className="row">
                <UserRound size={17} />
                {name}
                <b className="mono">{balance}</b>
              </strong>
              <OpticalButton
                iconOnly
                variant="ghost"
                aria-label="刷新账号"
                disabled={sessionPending || busy}
                onClick={() => void gateway.refreshSession()}
              >
                <RefreshCw size={16} />
              </OpticalButton>
            </div>
            <div className="session-links">
              <AccountLink />
              <GatewayLink />
              <a href="/keys">
                管理密钥
                <ArrowUpRight size={13} />
              </a>
            </div>
            <div className="spread wrap">
              <span className="dedicated-badge">
                <KeyRound size={14} />
                {account.token?.isDedicated
                  ? account.token.model_limits_enabled
                    ? '专用密钥 · 白名单'
                    : '专用全模型密钥'
                  : account.token
                    ? '普通密钥 · ' + account.token.name
                    : '未选用密钥'}
              </span>
              {dedicated && activeToken(dedicated) && !account.token?.isDedicated && (
                <OpticalButton
                  variant="tint"
                  disabled={busy || sessionPending}
                  onClick={() => void gateway.selectToken(dedicated.id)}
                >
                  使用专用密钥
                </OpticalButton>
              )}
            </div>
            {demo}
            {profiles}
            <details className="ordinary-keys">
              <summary>手动切换其他普通密钥</summary>
              <SelectField
                label="当前密钥"
                disabled={busy || sessionPending}
                value={String(account.token?.id ?? '')}
                options={[
                  ...(!account.token ? [{ value: '', label: '选择已有密钥', disabled: true }] : []),
                  ...account.tokens.map((t) => ({
                    value: String(t.id),
                    label:
                      (t.isDedicated ? '专属 · ' : '') +
                      t.name +
                      ' · #' +
                      t.id +
                      ' · ' +
                      t.group +
                      (activeToken(t) ? '' : ' · 不可用'),
                    disabled: !activeToken(t),
                  })),
                ]}
                onChange={(id) => void gateway.selectToken(Number(id))}
              />
              <small>普通密钥使用原有分组与模型限制。切换不会修改普通密钥。</small>
            </details>
          </>
        }
      />
    </OptionalPanel>
  ) : (
    <ModalDrawer title="工作台密钥与账号" onClose={onClose}>
      <div className="stack">
        {demo}
        {profiles}
        <AccountLink />
        <GatewayLink className="login-link" />
        <p>{gateway.demo ? '本地演示不消耗额度。' : '实时请求按实际用量计费。'}</p>
        {session.status === 'anonymous' && (
          <a href="/sign-in?redirect=%2Fclient%2F">登录中转站自动同步密钥</a>
        )}
        <OpticalButton
          variant="primary"
          onClick={() => {
            onClose()
            openDestination({ page: 'settings', section: 'gateway' })
          }}
        >
          配置密钥
        </OpticalButton>
      </div>
    </ModalDrawer>
  )
}
