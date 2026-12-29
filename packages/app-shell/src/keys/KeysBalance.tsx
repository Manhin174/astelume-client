import { useEffect, useState } from 'react'
import { ArrowUpRight, Cable, Copy, KeyRound, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Skeleton, ModalDrawer, OpticalButton, StatusPill, Switch } from '@astelume/ui-kit'
import {
  activeToken,
  parseLedger,
  type ApiKey,
  type Ledger,
  type SessionSnapshot,
} from '@astelume/core-sdk'
import { SessionBar } from '../SessionBar'
import { useShell } from '../context'
import {
  Busy,
  Empty,
  GatewayHealth,
  money,
  PageHeading,
  SearchBar,
  SelectField,
  SourceBadge,
} from '../shared'
import { UsageLogs, useWeek } from './Billing'
import { AssetSummary, UsageChart } from './Assets'
import { KeyForm } from './KeyForm'
import './keys.css'

const statuses = {
  active: '启用中',
  disabled: '已停用',
  revoked: '已吊销',
  expired: '已过期',
  exhausted: '额度耗尽',
}
function KeyStatus({ item }: { item: ApiKey }) {
  return (
    <StatusPill
      tone={
        item.status === 'active' ? 'positive' : item.status === 'disabled' ? 'neutral' : 'negative'
      }
      dot
    >
      {statuses[item.status]}
    </StatusPill>
  )
}
function KeyControls({ item, remove }: { item: ApiKey; remove: () => void }) {
  const { wallet, notify, connect } = useShell()
  const [busy, setBusy] = useState(false)
  async function toggle() {
    setBusy(true)
    try {
      await wallet.toggle(item)
      notify(item.status === 'active' ? '已停用密钥' : '已启用密钥')
    } catch {
      notify('无法更新密钥状态')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="key-controls">
      <Switch
        label={(item.status === 'active' ? '停用 ' : '启用 ') + item.name}
        checked={item.status === 'active'}
        onChange={() => void toggle()}
        disabled={busy || !['active', 'disabled'].includes(item.status)}
      />
      <OpticalButton
        variant="ghost"
        disabled={busy || item.status !== 'active'}
        onClick={() => connect(item)}
      >
        <Cable size={15} />
        一键接入
      </OpticalButton>
      <OpticalButton
        iconOnly
        variant="ghost"
        disabled={busy}
        aria-label={'吊销 ' + item.name}
        title="吊销密钥"
        onClick={remove}
      >
        <Trash2 size={16} />
      </OpticalButton>
    </div>
  )
}
function KeyCopy({ item }: { item: ApiKey }) {
  const { wallet, copy, notify } = useShell()
  async function copyKey() {
    try {
      await copy(
        await wallet.resolve(item),
        item.source === 'demo' ? '已复制演示密钥' : '已复制密钥，请及时清理剪贴板',
      )
    } catch {
      notify('无法读取完整密钥，请前往官网查看')
    }
  }
  return (
    <div className="key-copy">
      <code>{item.masked}</code>
      <OpticalButton
        variant="ghost"
        iconOnly
        aria-label={'复制 ' + item.name}
        title="复制密钥"
        onClick={() => void copyKey()}
      >
        <Copy size={15} />
      </OpticalButton>
    </div>
  )
}
function sessionLedger(account: SessionSnapshot, week?: Ledger['week']) {
  const unit = account.quotaPerUnit
  const ledger = parseLedger(
    {
      ...account.user,
      quota: account.user.quota / unit,
      used_quota: account.user.used_quota / unit,
    },
    account.tokens.map((t) => ({
      ...t,
      used_quota: t.used_quota / unit,
      remain_quota: t.remain_quota / unit,
      status: t.status === 1 && !activeToken(t) ? 3 : t.status,
    })),
    null,
  )
  if (week) ledger.week = week
  ledger.currency = 'USD'
  return ledger
}
function KeyList({ create, data }: { create: () => void; data: Ledger }) {
  const { wallet, notify, gateway, navigate } = useShell()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [target, setTarget] = useState<ApiKey>()
  const [busy, setBusy] = useState(false)
  const list = data.keys.filter(
    (item) =>
      (!status || item.status === status) &&
      (item.name + ' ' + item.masked + ' ' + item.group)
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  async function revoke() {
    if (!target || busy) return
    setBusy(true)
    try {
      await wallet.revoke(target)
      notify('已吊销密钥')
      setTarget(undefined)
    } catch {
      notify('吊销未完成，请刷新状态后再试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel key-table">
      <header className="key-toolbar">
        <h2 className="row">
          <KeyRound size={17} />
          API 密钥<span className="mono">{list.length}</span>
        </h2>
        <div className="row key-filters">
          <SearchBar placeholder="搜索密钥" value={search} onChange={setSearch} />
          <SelectField
            label="密钥状态"
            value={status}
            onChange={setStatus}
            options={[
              { value: '', label: '全部状态' },
              ...Object.entries(statuses).map(([value, label]) => ({ value, label })),
            ]}
          />
        </div>
        {gateway.account ? (
          <a className="link" href="/keys">
            新建密钥 <ArrowUpRight size={15} />
          </a>
        ) : (
          <OpticalButton variant="primary" onClick={create}>
            <Plus size={16} />
            新建密钥
          </OpticalButton>
        )}
      </header>
      {!list.length ? (
        <Empty>暂无匹配的密钥</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>名称</th>
              <th>密钥</th>
              <th>分组</th>
              <th>已用 / 上限</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {list.map((item) => (
              <tr key={item.id}>
                <td className="key-name">
                  <strong>
                    {gateway.dedicated?.id === Number(item.id) ? '专用 · ' : ''}
                    {item.name}
                  </strong>
                  <small>
                    {item.expiresAt
                      ? new Date(item.expiresAt).toLocaleDateString('zh-CN') + ' 到期'
                      : '长期有效'}
                  </small>
                </td>
                <td className="copy-cell">
                  {gateway.account ? <code>•••• #{item.id}</code> : <KeyCopy item={item} />}
                </td>
                <td className="group-cell">
                  <span className="tag mono">{item.group}</span>
                </td>
                <td className="quota-cell mono">
                  {money(item.used, data.currency)}{' '}
                  <span>/ {item.quota === null ? '不限' : money(item.quota, data.currency)}</span>
                </td>
                <td className="status-cell">
                  <KeyStatus item={item} />
                </td>
                <td className="actions-cell">
                  {gateway.account ? (
                    <OpticalButton
                      variant="tint"
                      disabled={item.status !== 'active'}
                      onClick={() => {
                        void gateway.selectToken(Number(item.id))
                        navigate('workbench')
                      }}
                    >
                      用于对话
                    </OpticalButton>
                  ) : (
                    <KeyControls item={item} remove={() => setTarget(item)} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {target && (
        <ModalDrawer
          title="吊销密钥"
          mode="modal"
          onClose={() => {
            if (!busy) setTarget(undefined)
          }}
          footer={
            <>
              <OpticalButton disabled={busy} onClick={() => setTarget(undefined)}>
                取消
              </OpticalButton>
              <OpticalButton disabled={busy} variant="danger" onClick={() => void revoke()}>
                确认吊销
              </OpticalButton>
            </>
          }
        >
          吊销「{target.name}」后，使用此密钥的应用将无法访问网关。此操作不可撤销。
        </ModalDrawer>
      )}
    </section>
  )
}

import { Xboard } from './Xboard'
export function KeysBalance() {
  const { wallet, navigate, gateway, destination, clearDestination, openDestination } = useShell()
  const [manualRevision, setRevision] = useState(0)
  const revision = manualRevision + gateway.billingRevision
  const week = useWeek(revision)
  const pending = gateway.account ? gateway.sessionPending : wallet.pending
  const { error } = wallet
  const ledger = gateway.account ? sessionLedger(gateway.account, week?.week) : wallet.ledger
  function refresh() {
    if (gateway.account) {
      void gateway.refreshSession()
      setRevision((n) => n + 1)
    } else void wallet.reload()
  }
  useEffect(() => {
    if (destination?.page !== 'keys' || gateway.session.status === 'checking') return
    const target =
      document.getElementById(destination.section === 'logs' ? 'usage-logs' : 'redeem-code') ??
      document.getElementById('usage-logs')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'center' })
    clearDestination()
  }, [destination, gateway.session.status, clearDestination])
  const [creating, setCreating] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  return (
    <>
      <PageHeading title="密钥与余额账本" meta={ledger && <SourceBadge source={ledger.source} />}>
        {gateway.account && (
          <OpticalButton
            variant="tint"
            onClick={() => openDestination({ page: 'keys', section: 'logs' })}
          >
            调用日志
          </OpticalButton>
        )}
        <OpticalButton variant="ghost" aria-label="刷新账本" disabled={pending} onClick={refresh}>
          <RefreshCw size={16} className={pending ? 'spin' : ''} />
          <span className="refresh-label">刷新账本</span>
        </OpticalButton>
      </PageHeading>
      {gateway.account && (
        <SessionBar
          busy={false}
          open={accountOpen ? 'account' : null}
          onOpen={() => setAccountOpen(true)}
          onClose={() => setAccountOpen(false)}
        />
      )}
      {!ledger ? (
        pending ? (
          <Busy text="正在读取账户" />
        ) : (
          <div className="panel padded">
            <Empty>
              <KeyRound size={25} />
              <h2>{error ? '暂时无法获取账本' : '连接账号查看账本'}</h2>
              <p>{error || '推理密钥不具备账号管理权限，请在设置中添加账号访问令牌和用户 ID。'}</p>
              <OpticalButton
                variant="primary"
                onClick={() => openDestination({ page: 'settings', section: 'gateway' })}
              >
                前往设置
              </OpticalButton>
            </Empty>
          </div>
        )
      ) : (
        <div className="stack">
          <div className="assets-row">
            <AssetSummary key={gateway.account?.user.id ?? 'guest'} data={ledger} />
            {!gateway.account &&
              ledger.keys
                .filter((k) => k.status === 'active')
                .slice(0, 1)
                .map((k) => (
                  <div className="panel quick-key" key={k.id}>
                    <div>
                      <small>快速复制</small>
                      <strong>{k.name}</strong>
                    </div>
                    <KeyCopy item={k} />
                  </div>
                ))}
            {gateway.billing && !week ? (
              <section
                className="panel usage-chart stack"
                role="status"
                aria-label="正在读取七日用量"
              >
                <Skeleton width="36%" height={24} />
                <Skeleton height={190} />
              </section>
            ) : (
              <UsageChart data={ledger} />
            )}
            {week?.error && <p role="alert">七日用量暂时无法读取，请刷新账本。</p>}
          </div>
          <div className="mobile-key-links spread">
            <GatewayHealth />
            <button className="link" onClick={() => navigate('models')}>
              浏览模型广场
              <ArrowUpRight size={15} />
            </button>
          </div>
          <KeyList data={ledger} create={() => setCreating(true)} />
          {creating && !gateway.account && <KeyForm close={() => setCreating(false)} />}
        </div>
      )}
      <div style={{ marginTop: 'var(--gap)' }}>
        <UsageLogs key={gateway.account?.user.id ?? 'guest'} revision={revision} />
      </div>
      <div style={{ marginTop: 'var(--gap)' }}>
        <Xboard />
      </div>
    </>
  )
}
