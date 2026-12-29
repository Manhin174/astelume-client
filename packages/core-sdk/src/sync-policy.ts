import { redactSecrets } from './security'

export const invalid = (): never => {
  throw new Error('同步包无效，或包含不可迁移的数据')
}
export const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
export function clean(v: string, max: number) {
  if (typeof v !== 'string' || v.length > max || v.includes('\u0000')) return invalid()
  const safe = redactSecrets(v)
    .replace(
      /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi,
      '[已隐藏私钥]',
    )
    .replace(
      /(?:\b(?:ghp_|github_pat_|xox[baprs]-|AKIA)[\w-]{8,}|\beyJ[\w-]{8,}\.[\w-]+\.[\w-]+)/g,
      '[已隐藏凭据]',
    )
    .replace(
      /(["']?(?:cookie|set-cookie|authorization|[\w-]{0,48}(?:token|password|secret|private[_-]?key|api[_-]?key|credential)|xboard|落地密码|管理令牌|口令|密钥)["']?\s*[:=：]\s*)[^\r\n,}]+/gi,
      '$1[已隐藏凭据]',
    )
    .replace(/\b(?!https?:\/\/)[a-z][a-z0-9+.-]{1,31}:\/\/[^\s]+/gi, '[已隐藏代理链接]')
  return safe.length <= max ? safe : invalid()
}

export function personalData(kind: 'memory' | 'instructions', input: unknown) {
  if (!object(input)) return invalid()
  const text = clean(input.text as string, kind === 'instructions' ? 8000 : 2000)
  if (!text.trim() || text !== input.text || /\bsk-[\w.-]+|access[_-]token/i.test(text))
    return invalid()
  return { text }
}
