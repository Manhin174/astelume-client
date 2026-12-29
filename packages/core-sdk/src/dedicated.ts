import type { ToolId } from './types'
import { isCautionGroup } from './pricing'
import type { SessionSnapshot, UserTokenSummary } from './session'

export const dedicatedName = 'Astelume Web 工作台'

export interface ToolIssue {
  tool: ToolId
  name: string
  group: string
  quotaUsd: string
  confirmed: true
}

export interface DedicatedKeyConfig {
  name: string
  group: string
  unlimitedQuota: boolean
  quotaUsd: string
  validity: 'keep' | 'never' | '7' | '30' | '90'
  modelLimitsEnabled: boolean
  models: string[]
  allowIps: string
  autoGroupsMode: 'inherit' | 'custom'
  autoGroups: string[]
  crossGroupRetry: boolean
}

export function dedicatedRoutes(account: SessionSnapshot) {
  const allowed = new Set([account.user.group, ...account.groups.map((g) => g.name)])
  allowed.delete('auto')
  const warnings = new Set(
    [...allowed].filter((g) =>
      isCautionGroup(g, account.groups.find((row) => row.name === g)?.ratio),
    ),
  )
  const order = account.autoGroups?.length ? account.autoGroups : [...allowed]
  const safe = [...new Set(order)].filter((g) => allowed.has(g) && !warnings.has(g))
  return { allowed, warnings, safe }
}

export function dedicatedConfig(
  account: SessionSnapshot,
  token?: UserTokenSummary,
): DedicatedKeyConfig {
  const { warnings, safe } = dedicatedRoutes(account)
  return {
    name: token?.name ?? dedicatedName,
    group: token?.group ?? 'auto',
    unlimitedQuota: token?.unlimited_quota ?? true,
    quotaUsd:
      token && !token.unlimited_quota ? String(token.remain_quota / account.quotaPerUnit) : '',
    validity: token && token.expired_time > 0 ? 'keep' : 'never',
    modelLimitsEnabled: token?.model_limits_enabled ?? false,
    models: token?.model_limits ?? [],
    allowIps: token?.allow_ips ?? '',
    autoGroupsMode: token?.auto_groups_mode ?? (warnings.size ? 'custom' : 'inherit'),
    autoGroups: token?.auto_groups ?? (warnings.size ? safe : []),
    crossGroupRetry: token?.cross_group_retry ?? true,
  }
}

// Decimal multiplication followed by a single half-up rounding to gateway units.
export function dollarQuota(usd: string, unit: number) {
  const value = usd.trim()
  if (!/^\d{1,16}(?:\.\d{1,18})?$/.test(value) || !Number.isSafeInteger(unit) || unit <= 0)
    throw new Error('请输入有效的美元上限')
  const scale = 10n ** BigInt(value.split('.')[1]?.length ?? 0)
  const quota = Number((BigInt(value.replace('.', '')) * BigInt(unit) + scale / 2n) / scale)
  if (!Number.isSafeInteger(quota) || quota <= 0) throw new Error('美元上限超出可用额度范围')
  return quota
}

function validNetwork(item: string) {
  const match = /^([0-9a-fA-F:.]+)(?:\/(\d{1,3}))?$/.exec(item)
  if (!match) return false
  const host = match[1]!
  const prefix = Number(match[2] ?? 0)
  if (!host.includes(':')) {
    const parts = host.split('.')
    return (
      prefix <= 32 &&
      parts.length === 4 &&
      parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)
    )
  }
  try {
    return prefix <= 128 && !!new URL('https://[' + host + ']/').hostname
  } catch {
    return false
  }
}

function validateList(values: string[], allowed: string[], message: string) {
  if (
    !values.length ||
    new Set(values).size !== values.length ||
    values.some((v) => !v || v.includes(',') || !allowed.includes(v))
  )
    throw new Error(message)
}

export function dedicatedPayload(
  config: DedicatedKeyConfig,
  account: SessionSnapshot,
  previous?: UserTokenSummary,
  now = Date.now(),
) {
  const name = config.name.trim()
  if (!name || [...name].length > 64 || /[\u0000-\u001f\u007f]/.test(name))
    throw new Error('密钥名称需为 1–64 个字符')
  const { group, validity, unlimitedQuota, modelLimitsEnabled, autoGroupsMode, crossGroupRetry } =
    config
  if ([unlimitedQuota, modelLimitsEnabled, crossGroupRetry].some((v) => typeof v !== 'boolean'))
    throw new Error('配置开关无效')
  const { warnings } = dedicatedRoutes(account)
  if (
    warnings.has(group) ||
    (group === 'auto' &&
      (autoGroupsMode === 'inherit'
        ? warnings.size > 0
        : config.autoGroups.some((g) => warnings.has(g))))
  )
    throw new Error('存在警示分组，请选用安全分组或自定义安全顺序')
  if (group === 'auto') {
    if (!['inherit', 'custom'].includes(autoGroupsMode)) throw new Error('当前不支持此自动分组策略')
    if (autoGroupsMode === 'custom')
      validateList(
        config.autoGroups,
        [account.user.group, ...account.groups.map((g) => g.name)].filter((g) => g !== 'auto'),
        '请按顺序选择可用分组，不能重复',
      )
  } else if (
    !group ||
    (group !== account.user.group && !account.groups.some((g) => g.name === group))
  )
    throw new Error('请选择可用分组')
  if (modelLimitsEnabled)
    validateList(config.models, account.models, '请至少选择一个可用模型，不能重复')
  const ips = [
    ...new Set(
      config.allowIps
        .split(/[,\r\n]/)
        .map((ip) => ip.trim())
        .filter(Boolean),
    ),
  ]
  if (!ips.every(validNetwork)) throw new Error('请填写有效的 IPv4、IPv6 或 CIDR 地址')
  const seconds = Math.floor(now / 1000)
  let expiry = -1
  if (validity === 'keep') {
    if (!previous || previous.expired_time <= seconds) throw new Error('请重新选择有效期')
    expiry = previous.expired_time
  } else if (validity !== 'never') {
    if (!['7', '30', '90'].includes(validity)) throw new Error('请选择有效期')
    expiry = seconds + Number(validity) * 86400
  }
  const unchanged =
    previous &&
    !previous.unlimited_quota &&
    config.quotaUsd === String(previous.remain_quota / account.quotaPerUnit)
  return {
    name,
    group,
    unlimited_quota: unlimitedQuota,
    remain_quota: unlimitedQuota
      ? 0
      : unchanged
        ? previous.remain_quota
        : dollarQuota(config.quotaUsd, account.quotaPerUnit),
    expired_time: expiry,
    model_limits_enabled: modelLimitsEnabled,
    model_limits: modelLimitsEnabled ? config.models.join(',') : '',
    allow_ips: ips.join(','),
    cross_group_retry: crossGroupRetry,
    ...(group === 'auto'
      ? {
          auto_groups_mode: autoGroupsMode,
          auto_groups: autoGroupsMode === 'custom' ? [...config.autoGroups] : [],
        }
      : {}),
  }
}
