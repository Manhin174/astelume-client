import { useState } from 'react'
import { CheckCircle2, Copy } from 'lucide-react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { groupOption } from '../models/prices'
import { calendarDay, maskKey, catalogGroups, safeGroup } from '@astelume/core-sdk'
import { useShell } from '../context'
import { SelectField } from '../shared'

export function KeyForm({ close }: { close: () => void }) {
  const { wallet, adapter, gateway } = useShell()
  const groups = catalogGroups(gateway.routingCatalog, gateway.account, [
    wallet.ledger?.group ?? '',
    ...(wallet.ledger?.keys ?? []).map((k) => k.group),
  ])
  const safe = groups.filter(safeGroup)
  const [name, setName] = useState('')
  const [selected, setGroup] = useState('')
  const group =
    safe.find((g) => g.name === selected)?.name ??
    safe.find((g) => g.name === wallet.ledger?.group)?.name ??
    safe[0]?.name ??
    ''
  const [quota, setQuota] = useState('')
  const [expires, setExpires] = useState('')
  const [created, setCreated] = useState<string | null>()
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [reveal, setReveal] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const demo = wallet.ledger?.source === 'demo'
  async function submit() {
    if (!name.trim() || !group || submitting) return
    if (!demo && new TextEncoder().encode(name.trim()).length > 50) {
      setError('密钥名称不能超过 50 个 UTF-8 字节。')
      return
    }
    setSubmitting(true)
    setError('')
    try {
      const result = await wallet.create({
        name: name.trim(),
        quota: quota ? Number(quota) : null,
        group,
        expiresAt: expires ? new Date(expires + 'T23:59:59').toISOString() : null,
      })
      setCreated(result)
    } catch {
      setError('新建失败，请检查名称、额度及账号权限。')
    } finally {
      setSubmitting(false)
    }
  }
  async function copyNew(value: string) {
    try {
      await adapter.shell.copyText(value)
      setCopied(true)
    } catch {
      setError('剪贴板不可用，请手动选择并复制。')
    }
  }
  return (
    <ModalDrawer
      mode="modal"
      title={created === undefined ? '新建密钥' : '已创建密钥'}
      onClose={() => {
        if (!submitting) close()
      }}
      footer={
        created === undefined ? (
          <>
            <OpticalButton onClick={close} disabled={submitting}>
              取消
            </OpticalButton>
            <OpticalButton
              variant="primary"
              type="submit"
              form="new-key-form"
              disabled={!name.trim() || !group || submitting}
            >
              {submitting ? '正在创建…' : '创建密钥'}
            </OpticalButton>
          </>
        ) : (
          <OpticalButton variant="primary" onClick={close}>
            完成
          </OpticalButton>
        )
      }
    >
      {created === undefined ? (
        <form
          id="new-key-form"
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          {demo && <p className="notice caution">本地演示密钥仅用于体验，无法调用网关。</p>}
          <label className="field">
            <span>密钥名称</span>
            <input
              className="input"
              data-autofocus
              maxLength={64}
              required
              placeholder="例如 claude-code-win"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="field">
            <span>模型分组</span>
            <SelectField
              label="模型分组"
              value={group}
              onChange={setGroup}
              options={groups.map((g) => ({ ...groupOption(g), disabled: !safeGroup(g) }))}
            />
          </div>
          <label className="field">
            <span>额度上限{demo ? '（元）' : '（网关额度）'}</span>
            <input
              className="input mono"
              type="number"
              min={demo ? 0.01 : 1}
              step={demo ? 0.01 : 1}
              max={Number.MAX_SAFE_INTEGER}
              value={quota}
              onChange={(e) => setQuota(e.target.value)}
              placeholder="留空表示不限额"
            />
          </label>
          <label className="field">
            <span>过期日期</span>
            <input
              className="input mono"
              type="date"
              min={calendarDay(new Date())}
              value={expires}
              onChange={(e) => setExpires(e.target.value)}
            />
          </label>
          <small>留空表示长期有效，指定日期于本地时间当天结束时过期。</small>
        </form>
      ) : (
        <div className="stack">
          <div className="row">
            <CheckCircle2 size={19} />
            <strong>{name}</strong>
          </div>
          {created ? (
            <>
              <p className="subtle">
                请妥善保存这次生成的{demo ? '演示' : ''}密钥。列表仅显示脱敏片段。
              </p>
              <code className="new-secret">{reveal ? created : maskKey(created)}</code>
              <OpticalButton variant="ghost" onClick={() => setReveal(!reveal)}>
                {reveal ? '隐藏密钥' : '显示本次密钥'}
              </OpticalButton>
              <OpticalButton onClick={() => void copyNew(created)}>
                <Copy size={15} />
                {copied ? '已复制' : '复制完整密钥'}
              </OpticalButton>
            </>
          ) : (
            <p>服务端未在创建响应中返回完整密钥。请在列表中复制，或前往官网查看。</p>
          )}
        </div>
      )}
      {error && (
        <p className="signal" role="alert">
          {error}
        </p>
      )}
    </ModalDrawer>
  )
}
