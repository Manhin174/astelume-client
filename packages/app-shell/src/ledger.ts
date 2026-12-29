import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { demoLedger, maskKey, type ApiKey, type Ledger, type NewKey } from '@astelume/core-sdk'
import type { PlatformAdapter } from '@astelume/platform-bridge'
import { readPreference, savePreference } from './appearance'
import type { Gateway } from './gateway'

const demoKey = 'astelume.demo.keys.v1'
function demoData(): Ledger {
  const data = demoLedger()
  const keys = readPreference<ApiKey[]>(demoKey, data.keys)
  if (Array.isArray(keys) && keys.every((k) => k?.source === 'demo')) data.keys = keys
  return data
}
export function useLedger(
  adapter: PlatformAdapter,
  gateway: Gateway,
  notify: (message: string) => void,
  enabled = true,
) {
  const { client, settings, demo } = gateway
  const account = Boolean(!gateway.account && settings.token && settings.userId)
  const usingDemo = demo && !account && !gateway.account
  const [ledger, setLedger] = useState<Ledger | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  // A late response from an earlier gateway may neither refresh this ledger
  // nor copy its token into an unrelated workspace.
  const scope = useMemo(() => Symbol(), [client, usingDemo, gateway.loading])
  const activeScope = useRef<symbol | null>(null)
  const checkScope = useCallback(() => {
    if (activeScope.current !== scope) throw new Error('账号已更换，请重试')
  }, [scope])
  const reload = useCallback(async () => {
    checkScope()
    const rev = ++sequence.current
    setError('')
    if (usingDemo) {
      setLedger(demoData())
      return
    }
    if (!account) {
      setLedger(null)
      return
    }
    setPending(true)
    try {
      const result = await client.ledger()
      if (sequence.current === rev) {
        setLedger(result)
        return result
      }
    } catch {
      if (sequence.current === rev) {
        setLedger(null)
        setError('无法读取账本，请检查账号访问令牌与用户 ID。')
      }
    } finally {
      if (sequence.current === rev) setPending(false)
    }
  }, [client, usingDemo, account, checkScope])
  useLayoutEffect(() => {
    activeScope.current = scope
    setLedger(null)
    setPending(false)
    if (enabled && !gateway.loading) void reload()
    return () => {
      sequence.current++
      activeScope.current = null
    }
  }, [reload, gateway.loading, scope, enabled])
  function update(keys: ApiKey[]) {
    checkScope()
    if (!ledger || ledger.source !== 'demo') return
    if (!savePreference(demoKey, keys)) notify('浏览器存储受限，演示更改仅在当前页面有效')
    setLedger({ ...ledger, keys })
  }
  async function create(input: NewKey) {
    checkScope()
    if (!ledger) throw new Error('请先连接账号')
    if (ledger.source === 'demo') {
      const id = 'demo-' + crypto.randomUUID()
      const key = 'demo-' + crypto.randomUUID()
      await adapter.secureStore.setSecret(id, key)
      update([
        { ...input, id, used: 0, masked: maskKey(key), status: 'active', source: 'demo' },
        ...ledger.keys,
      ])
      return key
    }
    const known = new Set(ledger.keys.map((k) => k.id))
    const result = await client.createToken(input)
    const updated = await reload()
    checkScope()
    if (result.key) return result.key.startsWith('sk-') ? result.key : 'sk-' + result.key
    // Some New API deployments only return success. Never guess which key
    // to disclose if two tabs created similarly named keys during the refresh.
    const candidates = updated?.keys.filter(
      (k) => !known.has(k.id) && k.name === input.name && k.group === input.group,
    )
    const id = result.id ?? (candidates?.length === 1 ? candidates[0]?.id : undefined)
    const value = id && !known.has(id) ? await client.getTokenSecret(id).catch(() => null) : null
    checkScope()
    return value
  }
  async function toggle(key: ApiKey) {
    checkScope()
    if (key.source === 'demo') {
      update(
        ledger!.keys.map((k) =>
          k.id === key.id ? { ...k, status: k.status === 'active' ? 'disabled' : 'active' } : k,
        ),
      )
    } else {
      await client.setTokenEnabled(key.id, key.status !== 'active')
      await reload()
    }
  }
  async function revoke(key: ApiKey) {
    checkScope()
    if (key.source === 'demo') {
      await adapter.secureStore.deleteSecret(key.id)
      update(ledger!.keys.filter((k) => k.id !== key.id))
    } else {
      await client.revokeToken(key.id)
      checkScope()
      try {
        await adapter.secureStore.deleteSecret('token.' + key.id)
      } catch {
        notify('已吊销，系统密钥链中的本地副本未能清除')
      }
      await reload()
    }
  }
  async function resolve(key: ApiKey) {
    checkScope()
    if (key.source === 'demo') {
      const saved = await adapter.secureStore.getSecret(key.id)
      checkScope()
      if (saved) return saved
      if (/^demo-[0-3]$/.test(key.id)) return 'demo-illustration-' + key.masked.slice(-4)
      throw new Error('本地演示密钥已失效')
    }
    const value = await client.getTokenSecret(key.id)
    checkScope()
    return value
  }
  return { ledger, reload, error, pending, create, toggle, revoke, resolve, account }
}
export type Wallet = ReturnType<typeof useLedger>
