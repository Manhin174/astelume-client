import { useCallback, useEffect, useRef, useState } from 'react'
import { CloudDownload } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import { validSyncCode, xboardOrigin, type Plan } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { AccountLink } from '../GatewayActions'
import { SectionTitle } from '../shared'

const errors: Record<string, string> = {
  api_key: '这是 sk- 开头的 API 密钥，已拦截且未发送。请前往账户网络中心生成一次性同步码。',
  invalid_code: '同步码格式不正确或无效。请复制完整短码，勿粘贴链接、密钥或登录凭据。',
  invalid_source: '同步来源不受信任，已拦截。本地订阅未更改。',
  busy: '另一项套餐操作正在进行。请先核对当前同步状态。',
  expired: '同步码已过期，请到统一账户中心重新获取。',
  invalidated: '同步码无效或已失效（409），可能已使用或过期。请核对账户与套餐后获取新码。',
  forbidden: '账户未获授权。请重新登录账户网络中心，确认套餐可用后获取新码。',
  rate_limited: '请求过于频繁。请稍后到账户网络中心获取新码。',
  timed_out: '网络超时，无法确认同步结果。请先读取已授权套餐核对状态，勿重复提交原码。',
  already_saved: '此码已在本机完成同步，无需重复提交。',
  unavailable: '暂时无法连接同步服务。请检查网络和服务版本后重新获取同步码。',
  invalid_response: '订阅配置未通过安全校验。本地订阅未更改，请获取新码。',
  keyring: '无法保存订阅。请解锁系统密钥链后重新获取同步码。',
  unknown_outcome: '无法确认同步结果。请先核对已授权套餐，勿重复提交原码。如需再次同步请获取新码。',
}

export function syncInputError(code: string, sensitive: (text: string) => boolean) {
  if (/^\s*(?:Bearer\s+)?sk-/i.test(code)) return errors.api_key
  if (!validSyncCode(code) || sensitive(code)) return errors.invalid_code
}

export function AccountSync({ busy, onSynced }: { busy: boolean; onSynced: (plan: Plan) => void }) {
  const { adapter, gateway } = useShell()
  const sync = adapter.capabilities.xboard.service?.sync
  const [source, setSource] = useState<{ origin: string; pending: boolean }>()
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const inFlight = useRef(false)
  const revision = useRef(0)
  const check = useCallback(
    async (discard = false) => {
      if (!sync) return
      const ticket = ++revision.current
      try {
        const next = await sync.status(discard)
        if (ticket !== revision.current) return
        if (
          !next ||
          typeof next.origin !== 'string' ||
          xboardOrigin(next.origin) !== next.origin ||
          typeof next.pending !== 'boolean' ||
          (next.pending && next.origin !== 'https://astelume.cc.cd')
        )
          throw new Error()
        setSource(next)
        if (next.pending && input.current) input.current.value = ''
      } catch {
        if (ticket !== revision.current) return
        setSource(undefined)
        setError(errors.unavailable!)
      }
    },
    [sync],
  )

  useEffect(() => {
    const ready = () => void check()
    ready()
    window.addEventListener('astelume:sync-ready', ready)
    return () => {
      revision.current++
      window.removeEventListener('astelume:sync-ready', ready)
    }
  }, [check])

  async function submit() {
    if (!sync || !source || busy || inFlight.current) return
    setError('')
    setMessage('')
    const code = source.pending ? undefined : (input.current?.value ?? '')
    if (input.current) input.current.value = ''
    const issue = code !== undefined && syncInputError(code, gateway.containsSecret)
    if (issue) {
      setError(issue)
      input.current?.focus()
      return
    }
    inFlight.current = true
    setWorking(true)
    try {
      const plan = await sync.withCode(code)
      adapter.capabilities.xboard.state = 'available'
      setMessage('订阅已保存到系统密钥链' + (plan.name ? ' · ' + plan.name : ''))
      onSynced(plan)
    } catch (reason) {
      // No exception text, user input or serialized native data reaches the UI.
      const kind =
        typeof reason === 'string' && Object.hasOwn(errors, reason) ? reason : 'unknown_outcome'
      setError(errors[kind]!)
    } finally {
      if (source.pending) await check()
      inFlight.current = false
      setWorking(false)
    }
  }

  return (
    <section className="panel padded stack account-sync" aria-label="统一账户订阅同步">
      <SectionTitle icon={CloudDownload} title="从 Astelume 统一账户一键同步">
        <AccountLink network />
      </SectionTitle>
      {sync ? (
        <>
          <p className="subtle" id="sync-guidance">
            仅使用你在账户网络中心生成的 32 位同步码，120 秒内有效，只能使用一次。
            同步会替换本机订阅，凭据仅存入系统密钥链，不会启动代理。
          </p>
          <form
            className="sync-entry"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            {source?.pending ? (
              <>
                <strong role="status">收到桌面同步请求。请确认由你本人发起。</strong>
                <OpticalButton disabled={working} onClick={() => void check(true)}>
                  忽略请求
                </OpticalButton>
              </>
            ) : (
              <label className="field">
                一次性同步码
                <input
                  className="input mono"
                  type="password"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  ref={input}
                  disabled={working || !source}
                  aria-describedby="sync-guidance"
                  placeholder="粘贴一次性同步码"
                  onPaste={(event) => {
                    // Reject before the browser strips line breaks or truncates the value.
                    const issue = syncInputError(
                      event.clipboardData.getData('text'),
                      gateway.containsSecret,
                    )
                    if (issue) {
                      event.preventDefault()
                      event.currentTarget.value = ''
                      setMessage('')
                      setError(issue)
                    }
                  }}
                  onInput={() => {
                    setError('')
                    setMessage('')
                  }}
                />
              </label>
            )}
            <OpticalButton variant="primary" type="submit" disabled={busy || working || !source}>
              {working ? '正在同步…' : source?.pending ? '确认同步订阅' : '同步最新订阅'}
            </OpticalButton>
          </form>
          {source && (
            <small>
              安全来源 · <bdi>{source.origin}</bdi>
            </small>
          )}
          {message && <p role="status">{message}</p>}
          {error && (
            <p role="alert" className="signal">
              {error}
            </p>
          )}
        </>
      ) : (
        <p className="subtle">
          请在账户网络中心选择「同步到 Astelume
          桌面工作台」。也可复制一次性同步码，在桌面版网络中心粘贴。浏览器不接收同步码。
        </p>
      )}
    </section>
  )
}
