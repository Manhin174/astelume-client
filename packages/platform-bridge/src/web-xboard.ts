import { networkPolicy, type Transport } from '@astelume/core-sdk'
import type { Plan, XboardCredentials } from './capabilities'
import { displayPlanName } from './xboard'
export { checkXboard } from './xboard'

export async function readWebPlan(
  transport: Transport,
  auth: XboardCredentials,
  signal: AbortSignal,
): Promise<Plan> {
  const res = await transport(
    auth.origin + '/api/v1/user/getSubscribe',
    {
      headers: { Authorization: auth.authorization, Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
      redirect: 'error',
    },
    networkPolicy('subscription'),
  )
  if (
    !res.ok ||
    res.redirected ||
    (res.url && res.url !== auth.origin + '/api/v1/user/getSubscribe')
  )
    throw new Error('套餐读取失败')
  const { data, success } = await res.json()
  if (
    success === false ||
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    (Object.hasOwn(data, 'subscribe_url') && Object.hasOwn(data, 'subscribeUrl'))
  )
    throw new Error('套餐数据无效')
  const bytes = (n: unknown) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null
  return {
    origin: auth.origin,
    name: displayPlanName(
      data.plan?.name,
      auth.authorization,
      data.token,
      data.subscribe_url ?? data.subscribeUrl,
    ),
    used: bytes(data.u) !== null && bytes(data.d) !== null ? bytes(data.u + data.d) : null,
    quota: bytes(data.transfer_enable),
    expiresAt: bytes(data.expired_at),
    resetAt: bytes(data.next_reset_at),
  }
}
