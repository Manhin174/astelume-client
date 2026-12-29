import { OpticalCheckbox } from '@astelume/ui-kit'
import { useState, useRef } from 'react'
import { ArrowDown, ArrowUp, SlidersHorizontal, Trash2 } from 'lucide-react'
import { ModalDrawer, OpticalButton, Switch } from '@astelume/ui-kit'
import {
  dedicatedConfig,
  dedicatedRoutes,
  dedicatedPayload,
  type DedicatedKeyConfig,
  type SessionSnapshot,
  type UserTokenSummary,
} from '@astelume/core-sdk'
import { useShell } from './context'
import { SelectField } from './shared'
import './dedicated.css'

export function DedicatedDrawer({
  controls,
  logout,
  initialCustom,
  locked,
  account,
  token,
  close,
}: {
  controls: React.ReactNode
  logout?: React.ReactNode
  initialCustom?: boolean
  locked?: boolean
  account: SessionSnapshot
  token?: UserTokenSummary
  close: () => void
}) {
  const { gateway, notify } = useShell()
  const [config, setConfig] = useState(() => dedicatedConfig(account, token))
  const [custom, setCustom] = useState(!!token || !!initialCustom)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const working = useRef(false)
  const busy = pending || gateway.sessionPending || !!locked
  const enabled = token?.status === 1
  const patch = (next: Partial<DedicatedKeyConfig>) => {
    setError('')
    setConfig((old) => ({ ...old, ...next }))
  }
  async function run(action: 'save' | 'toggle' | 'revoke') {
    if (working.current || busy) return
    if (action === 'save') {
      try {
        dedicatedPayload(config, account, token)
      } catch (e) {
        setCustom(true)
        setError(e instanceof Error ? e.message : '请检查配置')
        return
      }
    }
    working.current = true
    setPending(true)
    setError('')
    try {
      if (action === 'save') {
        if (token) await gateway.updateDedicatedToken(token.id, config)
        else await gateway.createDedicatedToken(config)
        notify(token ? '专用密钥配置已更新' : '已创建专用密钥')
      } else if (token && action === 'toggle') {
        await gateway.toggleDedicatedToken(token.id, !enabled)
        notify(enabled ? '专用密钥已禁用' : '专用密钥已启用')
      } else if (token && confirm) {
        await gateway.revokeDedicatedToken(token.id)
        notify('已撤销专用密钥')
      }
      close()
    } catch {
      setError('未能确认操作结果，请关闭面板并刷新账号核对，再决定是否重试。')
    } finally {
      working.current = false
      setPending(false)
    }
  }
  return (
    <ModalDrawer
      key={confirm ? 'revoke' : 'settings'}
      title={confirm ? '撤销专用密钥' : '工作台密钥与账号'}
      onClose={() => {
        if (!pending) close()
      }}
      footer={
        <>
          {error && (
            <p role="alert" className="dedicated-error">
              {error}
            </p>
          )}
          <OpticalButton
            data-autofocus={confirm ? true : undefined}
            disabled={pending}
            onClick={() => (confirm ? setConfirm(false) : close())}
          >
            取消
          </OpticalButton>
          <OpticalButton
            variant={confirm ? 'danger' : 'primary'}
            disabled={busy}
            onClick={() => void run(confirm ? 'revoke' : 'save')}
          >
            {pending ? '正在处理…' : confirm ? '确认撤销' : token ? '保存配置' : '确认创建'}
          </OpticalButton>
        </>
      }
    >
      {confirm && token ? (
        <p>撤销「{token.name}」后，所有使用它的请求将失去授权。此操作不可恢复。</p>
      ) : (
        <div className="dedicated-form">
          {controls}
          {locked && <small role="status">生成结束后可修改密钥配置。</small>}
          <div className="dedicated-summary">
            <strong>{config.name || '未命名'}</strong>
            <div>
              {config.group === 'auto' ? '自动多分组' : config.group} ·{' '}
              {config.modelLimitsEnabled ? config.models.length + ' 个模型' : '全模型'} ·{' '}
              {config.unlimitedQuota ? '不限额' : '$' + config.quotaUsd} ·{' '}
              {config.validity === 'never'
                ? '永不过期'
                : config.validity === 'keep'
                  ? '保留到期日'
                  : config.validity + ' 天'}
            </div>
            <small>
              {config.group === 'auto' &&
                (config.crossGroupRetry ? '已开启跨组降级。' : '已关闭跨组降级。')}
              {token ? '只修改这条专用密钥。' : '确认后创建独立密钥，已有密钥保持不变。'}
              实际用量从账号余额扣除。
            </small>
          </div>
          {token && (
            <div className="spread wrap">
              <OpticalButton
                disabled={busy || ![1, 2].includes(token.status)}
                variant="tint"
                onClick={() => void run('toggle')}
              >
                {enabled ? '禁用专用密钥' : '启用专用密钥'}
              </OpticalButton>
              <OpticalButton
                disabled={busy}
                variant="ghost"
                onClick={() => {
                  setError('')
                  setConfirm(true)
                }}
              >
                <Trash2 size={15} />
                撤销专用密钥
              </OpticalButton>
            </div>
          )}
          {!token && !initialCustom && (
            <OpticalButton
              variant="secondary"
              aria-expanded={custom}
              disabled={pending}
              onClick={() => setCustom(!custom)}
            >
              <SlidersHorizontal size={16} />
              {custom ? '收起自定义配置' : '自定义配置'}
            </OpticalButton>
          )}
          {custom && (
            <Options
              account={account}
              token={token}
              config={config}
              patch={patch}
              disabled={pending}
            />
          )}
          {logout}
        </div>
      )}
    </ModalDrawer>
  )
}

function Options({
  account,
  token,
  config,
  patch,
  disabled,
}: {
  account: SessionSnapshot
  token?: UserTokenSummary
  config: DedicatedKeyConfig
  patch: (next: Partial<DedicatedKeyConfig>) => void
  disabled: boolean
}) {
  const [query, setQuery] = useState('')
  const { allowed, warnings } = dedicatedRoutes(account)
  const groups = [...allowed].sort((a, b) => Number(warnings.has(a)) - Number(warnings.has(b)))
  const ordered = config.autoGroups
  function move(i: number, delta: number) {
    const next = [...ordered]
    next.splice(i + delta, 0, ...next.splice(i, 1))
    patch({ autoGroups: next })
  }
  const models = [...new Set([...account.models, ...config.models])].filter((m) =>
    m.toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <fieldset disabled={disabled} className="dedicated-options">
      <legend>密钥设置</legend>
      <label className="field">
        密钥名称
        <input
          className="input"
          value={config.name}
          onChange={(e) => patch({ name: e.target.value })}
        />
      </label>
      <div className="field">
        分组策略
        <SelectField
          label="分组策略"
          value={config.group}
          onChange={(group) => patch({ group })}
          options={[
            { value: 'auto', label: 'auto · 自动优选' },
            ...groups.map((g) => {
              const ratio = account.groups.find((item) => item.name === g)?.ratio
              return {
                value: g,
                label: ratio == null ? g : g + ' · ' + ratio + '×',
                warning: warnings.has(g),
                disabled: warnings.has(g),
              }
            }),
          ]}
        />
      </div>
      {config.group === 'auto' && (
        <>
          <div className="field">
            自动分组顺序
            <SelectField
              label="自动分组顺序"
              value={config.autoGroupsMode}
              options={[
                {
                  value: 'inherit',
                  label: '跟随中转站默认顺序',
                  disabled: warnings.size > 0,
                  warning: warnings.size > 0,
                },
                { value: 'custom', label: '自定义分组顺序' },
              ]}
              onChange={(autoGroupsMode) => patch({ autoGroupsMode })}
            />
          </div>
          {warnings.size > 0 && (
            <small className="signal">已检测到警示分组，请自定义安全的分组顺序。</small>
          )}
          {config.autoGroupsMode === 'custom' && (
            <div className="group-priority">
              {[...new Set([...ordered, ...account.autoGroups, ...groups])].map((group, i) => {
                const checked = ordered.includes(group)
                return (
                  <div className="priority-row" key={group}>
                    <label>
                      <OpticalCheckbox
                        checked={checked}
                        disabled={!checked && warnings.has(group)}
                        onChange={() =>
                          patch({
                            autoGroups: checked
                              ? ordered.filter((g) => g !== group)
                              : [...ordered, group],
                          })
                        }
                      />
                      {checked ? i + 1 + ' · ' : ''}
                      {group}
                      {warnings.has(group) && <small className="signal"> · 警示</small>}
                    </label>
                    {checked && (
                      <>
                        <OpticalButton
                          iconOnly
                          variant="ghost"
                          aria-label={'上移 ' + group}
                          disabled={!i}
                          onClick={() => move(i, -1)}
                        >
                          <ArrowUp size={16} />
                        </OpticalButton>
                        <OpticalButton
                          iconOnly
                          variant="ghost"
                          aria-label={'下移 ' + group}
                          disabled={i === ordered.length - 1}
                          onClick={() => move(i, 1)}
                        >
                          <ArrowDown size={16} />
                        </OpticalButton>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}
      <div className="spread">
        失败降级
        <Switch
          label="跨组降级"
          checked={config.crossGroupRetry}
          onChange={(crossGroupRetry) => patch({ crossGroupRetry })}
        />
      </div>
      <small>
        从输入岛指定分组后，发送前同步专属密钥路由。开启降级时优先所选分组，随后尝试其他可用分组。
      </small>
      <div className="spread">
        不限额
        <Switch
          label="不限额"
          checked={config.unlimitedQuota}
          onChange={(unlimitedQuota) => patch({ unlimitedQuota })}
        />
      </div>
      {!config.unlimitedQuota && (
        <label className="field">
          剩余额度上限（美元）
          <input
            className="input"
            inputMode="decimal"
            value={config.quotaUsd}
            onChange={(e) => patch({ quotaUsd: e.target.value })}
          />
        </label>
      )}
      <div className="field">
        有效期
        <SelectField<DedicatedKeyConfig['validity']>
          label="有效期"
          value={config.validity}
          onChange={(validity) => patch({ validity })}
          options={[
            ...(token && token.expired_time > 0
              ? [
                  {
                    value: 'keep' as const,
                    label: '保留至 ' + new Date(token.expired_time * 1000).toLocaleString('zh-CN'),
                  },
                ]
              : []),
            { value: 'never', label: '永不过期' },
            { value: '7', label: '7 天' },
            { value: '30', label: '30 天' },
            { value: '90', label: '90 天' },
          ]}
        />
      </div>
      <div className="spread">
        全模型（含未来新增）
        <Switch
          label="全模型（含未来新增）"
          checked={!config.modelLimitsEnabled}
          onChange={(all) => patch({ modelLimitsEnabled: !all })}
        />
      </div>
      {config.modelLimitsEnabled && (
        <div className="field">
          模型白名单 · 已选 {config.models.length}
          <input
            className="input"
            type="search"
            aria-label="搜索可用模型"
            placeholder="按模型 ID 搜索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="model-checks">
            {models.map((m) => (
              <label key={m}>
                <OpticalCheckbox
                  checked={config.models.includes(m)}
                  onChange={(isChecked) =>
                    patch({
                      models: isChecked
                        ? [...config.models, m]
                        : config.models.filter((s) => s !== m),
                    })
                  }
                />
                {m}
              </label>
            ))}
            {!models.length && <small>没有匹配的模型</small>}
          </div>
        </div>
      )}
      <label className="field">
        IP 白名单（可选）
        <textarea
          rows={2}
          className="input"
          placeholder="IP 或 CIDR，以逗号或换行分隔"
          value={config.allowIps}
          onChange={(e) => patch({ allowIps: e.target.value })}
        />
      </label>
    </fieldset>
  )
}
