import { useEffect, useRef, useState } from 'react'
import { normalizeBaseUrl, type ProbeResult } from '@astelume/core-sdk'
import { useShell } from '../context'
export function useGatewayEditor() {
  const { adapter, gateway } = useShell()
  const { settings } = gateway
  useEffect(() => {
    setBaseUrl(settings.baseUrl)
    setUserId(settings.userId)
    setApiKey('')
    setToken('')
    setRemoveKey(false)
    setRemoveToken(false)
    setResult(undefined)
  }, [gateway.profileId, settings.baseUrl, settings.userId, gateway.account?.user.id])
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl)
  const [apiKey, setApiKey] = useState('')
  const [token, setToken] = useState('')
  const [removeKey, setRemoveKey] = useState(false)
  const [removeToken, setRemoveToken] = useState(false)
  const [userId, setUserId] = useState(settings.userId)
  const [result, setResult] = useState<ProbeResult>()
  const [running, setRunning] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const changed = (() => {
    try {
      return normalizeBaseUrl(baseUrl) !== settings.baseUrl
    } catch {
      return true
    }
  })()
  const effectiveKey = apiKey.trim() || (!changed && !removeKey ? settings.apiKey : '')
  const effectiveToken = token.trim() || (!changed && !removeToken ? settings.token : '')
  const [probeError, setProbeError] = useState('')
  const probeRevision = useRef(0)
  useEffect(() => {
    probeRevision.current++
    setResult(undefined)
    setError('')
    setProbeError('')
  }, [baseUrl, apiKey, removeKey, gateway.profileId, gateway.account?.user.id])

  async function save() {
    setError('')
    if (gateway.custom) {
      setSaving(true)
      try {
        await gateway.replaceProfileKey(apiKey)
        setApiKey('')
      } catch {
        setError('请使用当前网关的独立密钥。远程网关不能留空，也不能复用其他档案的凭据。')
      } finally {
        setSaving(false)
      }
      return
    }
    if (Boolean(effectiveToken) !== Boolean(userId.trim()) && !removeToken && !changed) {
      setError('账号访问令牌和用户 ID 需同时填写。')
      return
    }
    if (effectiveToken && !/^\d+$/.test(userId.trim())) {
      setError('请填写正确的数字用户 ID。')
      return
    }
    if (
      !changed &&
      settings.userId !== userId.trim() &&
      effectiveToken === settings.token &&
      effectiveToken
    ) {
      setError('切换用户 ID 时请重新输入账号访问令牌。')
      return
    }
    setSaving(true)
    try {
      await gateway.save({
        baseUrl,
        apiKey: effectiveKey,
        token: effectiveToken,
        userId: effectiveToken ? userId.trim() : '',
      })
      setApiKey('')
      setToken('')
      setBaseUrl(normalizeBaseUrl(baseUrl))
      if (!effectiveToken) setUserId('')
      setRemoveToken(false)
      setRemoveKey(false)
    } catch (err) {
      setError(
        err instanceof Error && /^(网关|请使用|更换网关)/.test(err.message)
          ? err.message
          : '无法保存，请检查密钥存储与网关地址。',
      )
    } finally {
      setSaving(false)
    }
  }
  async function diagnose() {
    const ticket = ++probeRevision.current
    setRunning(true)
    setProbeError('')
    setResult(undefined)
    try {
      const url = normalizeBaseUrl(baseUrl)
      if (!gateway.custom && !gateway.acceptsCredential(url, effectiveKey)) {
        setProbeError('更换网关需重新提供此站点的凭据')
        return
      }
      const result = await (gateway.custom
        ? gateway.probeCustom()
        : adapter.gatewayProbe(url, effectiveKey || undefined))
      if (ticket === probeRevision.current) setResult(result)
    } catch {
      if (ticket === probeRevision.current)
        setProbeError('无法连接，请检查网关地址、网络和安全设置。')
    } finally {
      setRunning(false)
    }
  }
  return {
    baseUrl,
    setBaseUrl,
    apiKey,
    setApiKey,
    token,
    setToken,
    userId,
    setUserId,
    removeKey,
    setRemoveKey,
    removeToken,
    setRemoveToken,
    changed,
    running,
    saving,
    error,
    save,
    probeError,
    result,
    diagnose,
  }
}
