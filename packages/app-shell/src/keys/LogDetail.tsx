import { useState } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import {
  catalogGroups,
  defaultGroup,
  isCautionGroup,
  isChatModel,
  modelGroups,
  safeGroup,
  safePreferenceLabel,
  type Model,
  type SessionSnapshot,
  type UsageLog,
  type UserTokenSummary,
} from '@astelume/core-sdk'
import { useShell } from '../context'
import { money } from '../shared'

export function reuseProblem(
  row: UsageLog,
  model?: Model,
  account?: SessionSnapshot,
  token?: UserTokenSummary,
  warned = false,
): string {
  if (warned || row.cautionGroup || isCautionGroup(row.group))
    return '该记录使用警示分组，已拦截复用。请在模型与分组面板选择安全分组。'
  if ([row.model, row.group].some((v) => !safePreferenceLabel(v) || v === '已脱敏'))
    return '模型或分组缺失或已脱敏，无法复用。'
  if (
    !model ||
    model.id !== row.model ||
    !isChatModel(model) ||
    model.deprecated ||
    (account && !account.models.includes(row.model)) ||
    (token?.model_limits_enabled && !token.model_limits.includes(row.model))
  )
    return '此模型已不可用或不支持对话，请重新选择。'
  const options = modelGroups(model, account, token)
  const target = options.find((g) => g.name === row.group)
  if (target && !safeGroup(target)) return '该分组目前为警示分组，已拦截复用。'
  if (!target || defaultGroup(options, row.group) !== row.group)
    return '当前密钥无法安全使用此分组，请检查分组与模型权限。'
  return ''
}

export function LogDetail({
  row,
  type,
  close,
}: {
  row: UsageLog
  type: string
  close: () => void
}) {
  const { gateway, tryModel } = useShell()
  const [error, setError] = useState('')
  function reuse() {
    const { account, routingCatalog, sessionModels } = gateway
    const model = (sessionModels ?? routingCatalog.models).find((m) => m.id === row.model)
    const warned = catalogGroups(routingCatalog, account).some(
      (g) => g.name === row.group && !safeGroup(g),
    )
    const problem = reuseProblem(row, model, account, account?.token, warned)
    if (problem || !model) return setError(problem)
    close()
    tryModel(model, row.group)
  }
  const tokens = (value: number | null) => value?.toLocaleString('en-US') ?? '—'
  const fields = [
    [
      '时间',
      row.createdAt ? new Date(row.createdAt).toLocaleString('zh-CN', { hour12: false }) : '—',
    ],
    ['模型', row.model || '—'],
    ['分组', row.group || '—'],
    ['类型', type],
    ['状态', row.status + (row.httpStatus ? ' · HTTP ' + row.httpStatus : '')],
    ['耗时', row.seconds === null ? '—' : row.seconds + ' s'],
    ['输入 Token', tokens(row.input)],
    ['输出 Token', tokens(row.output)],
    ['缓存读取 Token', tokens(row.cacheRead)],
    ['缓存写入 Token', tokens(row.cacheWrite)],
  ] as const
  return (
    <ModalDrawer
      title="调用日志详情"
      onClose={close}
      footer={
        <div className="log-reuse">
          {error && (
            <p role="alert" className="signal">
              {error}
            </p>
          )}
          <OpticalButton variant="primary" onClick={reuse}>
            <MessageSquarePlus size={17} />
            用此模型与分组开启新对话
          </OpticalButton>
        </div>
      }
    >
      <div className="log-amount">
        实扣费用（USD）
        <strong className="mono">{money(row.amount, 'USD', 6)}</strong>
      </div>
      <dl className="log-details">
        {fields.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd className="mono">{value}</dd>
          </div>
        ))}
      </dl>
      <small className="subtle">
        “—” 表示网关未返回。仅带入模型与分组，不会发送消息或重放请求。
      </small>
    </ModalDrawer>
  )
}
