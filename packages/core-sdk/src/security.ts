import { redactContainers } from './privacy'
export const DEFAULT_GATEWAY = 'https://astelume.cc.cd'

// These strings can come from an untrusted directory, a local preference or a text input.
export function safePreferenceLabel(value: unknown, limit = 256): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    !/[\p{Cc}\p{Cf}]|:\/\/|[?&#=]/u.test(value) &&
    !/(?:^|[^a-z0-9])(?:sk[-_]|rk[-_]|pk[-_](?:test|live)|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA[A-Z0-9]{16}|AIza|eyJ[\w-]+\.|(?:api[-_]?key|bearer|auth[-_]?token|password|secret|token)[-_: ])/i.test(
      value,
    ) &&
    redactSecrets(value) === value
  )
}

/** Field names are significant even when an opaque value has no recognizable prefix. */
export function credentialField(name: string) {
  return /^(?:(?:access|auth|refresh)[_-]?token|auth[_-]?data|(?:x[_-]?)?api[_-]?key|token|authorization|auth|password|bearer|secret|(?:subscribe|subscription)[_-]?(?:url|token)|xboard[_-]?(?:token|authorization)|sid|(?:set[_-]?)?cookie|session(?:[_-]?(?:id|token|cookie))?|(?:x[_-]?)?csrf(?:[_-]?token)?|x[_-]auth[_-]session|sync[_-]?code)$/i.test(
    name,
  )
}
/** URL data is validated as supplied as well as after nested percent decoding.
 * A malformed escape or unresolved nesting fails closed. This function never
 * constructs a URL from a decoded string. */
export function unsafeUrlPart(value: string, part?: 'name' | 'fragment') {
  for (let i = 0; i < 4; i++) {
    if (
      /[\\\p{Cc}\p{Cf}]/u.test(value) ||
      (part === 'name' && (credentialField(value) || /^(?:key|code)$/i.test(value))) ||
      (part === 'fragment' &&
        value.split(/[?&#;]/).some((item) => {
          const key = item.split('=')[0]!
          return credentialField(key) || /^(?:key|code)$/i.test(key)
        })) ||
      redactCredentials(value) !== value ||
      /access[_-]?token|[?&#;](?:api[_-]?key|auth|key|token|signature|password|secret|(?:x-(?:amz|goog)-)?(?:signature|security-token|credential))=/i.test(
        value,
      )
    )
      return true
    if (!/%[a-f\d]{2}/i.test(value)) return false
    try {
      value = decodeURIComponent(value)
    } catch {
      return true
    }
  }
  return true
}

export function normalizeBaseUrl(input: string): string {
  let url: URL
  try {
    url = new URL(input.trim())
    if (unsafeUrlPart(input)) throw new Error()
  } catch {
    throw new Error('网关地址格式无效')
  }
  if (
    !/^https?:\/\/[^/?#]+/i.test(input.trim()) ||
    input.trim().split('://')[1]?.split('/')[0]?.includes('@')
  )
    throw new Error('网关地址格式无效')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[?#]/.test(input) ||
    /[\s\\]/.test(input.trim()) ||
    url.pathname.includes('//') ||
    /\bsk-[\w-]+/i.test(input)
  ) {
    throw new Error('请使用不含凭据、查询参数和锚点的 HTTPS 网关地址')
  }
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
}

export function maskKey(value: string): string {
  if (!value) return '—'
  if (value.length < 12) return '••••'
  return value.slice(0, value.startsWith('sk-') ? 5 : 3) + '...' + value.slice(-4)
}

/** Decode a size-checked field without allocating one boxed array entry per byte. */
export function decodeBase64Bytes(encoded: string): Uint8Array<ArrayBuffer> {
  const raw = atob(encoded)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

/** Only allow a sanitized, single-line summary into diagnostics. Never echo a response body. */
export function redactDiagnostic(input: string): string {
  return redactContainers(input)
    .replace(/(https?:\/\/)[^\s/]+@/gi, '$1')
    .replace(/[?#][^\s]*/g, '')
    .replace(/(?:bearer|basic)\s+[^\s,;]+/gi, '[redacted]')
    .replace(
      /(["']?(?:authorization|x-api-key|api[_-]?key|access[_-]?token|auth[_-]?token|password|secret|token)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi,
      '$1[redacted]',
    )
    .replace(/\bsk-[\w.-]+|access[_-]token/gi, '[redacted]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 300)
}

/** Keep message formatting and ordinary URLs intact while masking credential literals. */
export function redactCredentials(text: string): string {
  return redactContainers(text)
    .replace(/astsync_[a-z0-9_-]+/gi, '[已隐藏同步令牌]')
    .replace(/\bsk-[\w.-]+/gi, '[已隐藏密钥]')
    .replace(/((?:bearer|basic)\s+)[^\s,;]+/gi, '$1[已隐藏密钥]')
    .replace(
      /(["']?(?:x-api-key|api[_-]?key|access[_-]?token|auth[_-]?token|password)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi,
      '$1[已隐藏密钥]',
    )
    .replace(/[?&](?:access_token|api_key|auth|token|key)=[^\s]+/gi, '[已隐藏参数]')
    .replace(/access[_-]token/gi, '[已隐藏字段]')
}

export function redactSecrets(text: string): string {
  return redactCredentials(
    text.replace(/(https?:\/\/[^\s?#]+)\?[^\s]*/gi, '$1').replace(/(https?:\/\/)[^\s/]+@/gi, '$1'),
  )
}
