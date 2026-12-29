import { useState } from 'react'
import { KeyRound, ShieldCheck } from 'lucide-react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import {
  dollarQuota,
  catalogGroups,
  safeGroup,
  dedicatedName,
  type ToolId,
  toolDefinition,
  redactSecrets,
} from '@astelume/core-sdk'
import { useShell } from '../context'
import { SelectField } from '../shared'
import { groupOption } from '../models/prices'

export function ToolKey({ tool, disabled }: { tool: ToolId; disabled: boolean }) {
  const { gateway, notify } = useShell()
  const account = gateway.account
  const issued = gateway.issuedTool(tool)
  const label = tool === 'cursor' ? 'Cursor' : toolDefinition(tool).name
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('Astelume · ' + label)
  const [selected, setGroup] = useState('')
  const [quota, setQuota] = useState('5.00')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!account) return null
  const allowedGroups = new Set([account.user.group, ...account.groups.map((g) => g.name)])
  const options = catalogGroups(gateway.routingCatalog, account).filter((g) =>
    allowedGroups.has(g.name),
  )
  const hasWarning = options.some((g) => !safeGroup(g))
  options.push({
    name: 'auto',
    description: '按账号默认顺序路由',
    ratio: null,
    cautionGroup: hasWarning,
  })
  const safe = options.filter(safeGroup)
  const group =
    safe.find((g) => g.name === selected)?.name ??
    safe.find((g) => g.name === account.user.group)?.name ??
    safe[0]?.name ??
    ''
  const duplicate =
    account.tokens.some((t) => t.name === name.trim()) || name.trim() === dedicatedName
  const sensitive = gateway.containsSecret(name) || redactSecrets(name) !== name
  let validQuota = true
  if (quota.trim())
    try {
      dollarQuota(quota, account.quotaPerUnit)
    } catch {
      validQuota = false
    }
  const allowed = !duplicate && !sensitive && validQuota && !!name.trim() && !!group
  async function create() {
    if (!allowed || busy || disabled || gateway.sessionPending) return
    setBusy(true)
    try {
      await gateway.createToolToken({
        tool,
        name: name.trim(),
        quotaUsd: quota.trim(),
        group,
        confirmed: true,
      })
      setOpen(false)
      notify('已为 ' + label + ' 签发密钥并选入配置')
    } catch {
      setError('未能核对签发结果。密钥可能已创建，请先在账号控制台核对，避免重复签发。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="tool-key">
      <div className="spread wrap">
        <strong className="row">
          <ShieldCheck size={17} />
          {label} 专用密钥
        </strong>
        <OpticalButton
          variant="tint"
          disabled={disabled || gateway.sessionPending || busy}
          onClick={() => {
            setOpen(true)
            setError('')
          }}
        >
          <KeyRound size={15} />
          签发独立密钥
        </OpticalButton>
      </div>
      <p className="subtle">
        {issued
          ? '已选用 ' + issued.name + ' · ' + issued.group + '。仅在本次登录中保留快捷接入。'
          : '使用已同步账号为此工具单独设置限额与分组，工作台继续使用原密钥。'}
      </p>
      {open && (
        <ModalDrawer
          mode="modal"
          title={'为 ' + label + ' 签发独立密钥'}
          onClose={() => {
            if (!busy) setOpen(false)
          }}
          footer={
            <>
              <OpticalButton disabled={busy} onClick={() => setOpen(false)}>
                取消
              </OpticalButton>
              <OpticalButton
                variant="primary"
                disabled={!allowed || busy || gateway.sessionPending || !!error}
                onClick={() => void create()}
              >
                {busy ? '正在核对…' : '确认签发并选用'}
              </OpticalButton>
            </>
          }
        >
          <div className="stack">
            <p>
              将使用账号 {account.user.display_name || account.user.username}{' '}
              创建一把新密钥，长期有效。{issued ? '原工具密钥仍然有效。' : ''}
              使用后按网关实际用量扣费。
            </p>
            <label className="field">
              密钥名称
              <input
                className="input"
                value={name}
                maxLength={64}
                data-autofocus
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {(duplicate || sensitive) && (
              <small role="alert">
                {duplicate ? '名称已存在或被工作台保留，请换一个名称' : '名称不能包含敏感信息'}
              </small>
            )}
            <label className="field">
              额度上限（美元）
              <input
                className="input"
                inputMode="decimal"
                placeholder="留空表示不限额"
                value={quota}
                onChange={(e) => setQuota(e.target.value)}
              />
            </label>
            {!validQuota && <small role="alert">请输入有效的正数金额</small>}
            <div className="field">
              <span>绑定分组</span>
              <SelectField
                label="绑定分组"
                value={group}
                options={options.map((g) => ({ ...groupOption(g), disabled: !safeGroup(g) }))}
                onChange={setGroup}
              />
            </div>
            <small>
              额度{quota.trim() ? '上限 $' + quota : '不限'} · {group} ·
              仅自动填入当前工具的配置。复制或写入需另行操作。
            </small>
            {error && <p role="alert">{error}</p>}
          </div>
        </ModalDrawer>
      )}
    </div>
  )
}
