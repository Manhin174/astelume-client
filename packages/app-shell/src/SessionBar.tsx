import { DeferredPanel } from './OptionalPanel'
import { useState, lazy } from 'react'
import { ArrowUpRight, KeyRound, FlaskConical, UserRound } from 'lucide-react'
import { activeToken, dedicatedConfig } from '@astelume/core-sdk'
import { OpticalButton } from '@astelume/ui-kit'
import { GatewayLink } from './GatewayActions'
import { useShell } from './context'
import './session.css'

const AccountPanel = lazy(() => import('./AccountPanel'))
export function KeyNotice({ open, busy }: { open: () => void; busy: boolean }) {
  const { gateway, notify } = useShell()
  const { account, dedicated, session } = gateway
  const [creating, setCreating] = useState(false)
  const [deferred, setDeferred] = useState<number>()
  async function enable() {
    if (!account || creating || gateway.sessionPending) return
    setCreating(true)
    try {
      await gateway.createDedicatedToken(dedicatedConfig(account))
      notify('已启用工作台专属全模型密钥')
    } catch {
      notify('暂时无法确认创建结果，请刷新账号核对后再试')
    } finally {
      setCreating(false)
    }
  }
  if (session.status === 'error')
    return (
      <div className="key-init">
        账号同步失败{' '}
        <button type="button" onClick={() => void gateway.refreshSession()}>
          重新同步
        </button>
      </div>
    )
  if (!account) return null
  if (account.keyError || gateway.sessionModels?.length === 0 || (dedicated && !account.token))
    return (
      <div className="key-init" role="alert">
        {account.keyError
          ? '密钥载入失败'
          : account.token
            ? '当前密钥没有可用模型'
            : dedicated && activeToken(dedicated)
              ? '指定的密钥不可用，请重新选择'
              : '工作台密钥已停用或过期'}
        <button type="button" onClick={open}>
          检查密钥
        </button>
      </div>
    )
  if (dedicated || (account.token && deferred === account.user.id)) return null
  return (
    <div className="key-init">
      <span>
        <KeyRound size={15} />
        一键启用工作台专属全模型密钥
      </span>
      <button
        type="button"
        disabled={busy || creating || gateway.sessionPending}
        onClick={() => void enable()}
      >
        {creating ? '启用中…' : '直接启用'}
      </button>
      <button type="button" onClick={open}>
        自定义参数
      </button>
      {account.token && (
        <button type="button" onClick={() => setDeferred(account.user.id)}>
          稍后启用
        </button>
      )}
    </div>
  )
}

export function SessionBar({
  busy,
  open,
  onOpen,
  onClose,
}: {
  busy: boolean
  open: 'account' | 'custom' | null
  onOpen: () => void
  onClose: () => void
}) {
  const { gateway } = useShell()
  const { session, account } = gateway
  const name = account?.user.display_name || account?.user.username
  const balance = account
    ? (account.user.quota / account.quotaPerUnit).toLocaleString('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 6,
      })
    : ''
  return (
    <div className="session-bar">
      {session.status === 'anonymous' ? (
        <>
          <a
            className="login-link"
            aria-label="登录中转站自动同步密钥"
            href="/sign-in?redirect=%2Fclient%2F"
          >
            登录
            <ArrowUpRight size={14} />
          </a>
          <GatewayLink className="login-link" />
        </>
      ) : (
        <button
          className="balance-chip"
          type="button"
          aria-label={
            '账号与余额 ' +
            (account
              ? (name || '') + ' · ' + Array.from(name || 'A')[0] + ' ' + balance
              : gateway.demo
                ? '演示'
                : '实时')
          }
          data-tooltip={name || '工作台账号'}
          onClick={onOpen}
        >
          {account ? (
            <>
              <span className="avatar">{Array.from(name || 'A')[0]}</span>
              <b className="mono">{balance}</b>
            </>
          ) : gateway.demo ? (
            <>
              <FlaskConical size={15} />
              演示
            </>
          ) : (
            <>
              <UserRound size={15} />
              {gateway.custom ? gateway.profileName : '实时'}
            </>
          )}
        </button>
      )}
      <OpticalButton
        iconOnly
        variant="ghost"
        aria-label="工作台密钥设置"
        title="工作台密钥与账号"
        onClick={onOpen}
      >
        <KeyRound size={17} />
      </OpticalButton>
      {open && (
        <DeferredPanel close={onClose}>
          <AccountPanel busy={busy} name={name} balance={balance} open={open} onClose={onClose} />
        </DeferredPanel>
      )}
    </div>
  )
}
