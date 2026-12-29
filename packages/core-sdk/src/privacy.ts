import type { Attachment } from './types'

export const categories = {
  KEY: 'API 密钥',
  GITHUB: 'GitHub 令牌',
  AWS: 'AWS 访问密钥',
  JWT: 'JWT',
  PEM: 'PEM 私钥',
  DATABASE: '数据库密码',
  PHONE: '大陆手机号',
  ID: '身份证号',
  CARD: '银行卡号',
  SECRET: '高熵凭据',
}
export type SensitiveCategory = keyof typeof categories

// Ordered by specificity. Replace whole containers before looking for embedded
// keys. Bounded candidate lengths make scans predictable even on large files.
const rules: [SensitiveCategory, RegExp][] = [
  [
    'PEM',
    /-----BEGIN (?:[A-Z0-9]+ ){0,5}PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ ){0,5}PRIVATE KEY-----|$)/g,
  ],
  [
    'DATABASE',
    /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis[s]?|mssql|sqlserver|amqp[s]?|oracle):\/\/[^\s/:@]{0,255}:[^\s/@]{1,2048}@[^\s"'<>]+/gi,
  ],
  ['JWT', /\beyJ[A-Za-z0-9_-]{3,}\.[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]+/g],
  ['GITHUB', /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_-]{4,}/gi],
  ['AWS', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  // Also applied by redactContainers to diagnostics, local metadata and
  // portable records. An account link is sensitive even without an API key.
  ['SECRET', /\bastelume:\/\/net\/sync\?[^\s"'<>]+/gi],
  ['SECRET', /\/hub-api\/subscription\/[^\s"'<>]+/gi],
  ['SECRET', /\bhttps?:\/\/sub\.astelume\.cc\.cd\.?(?::\d+)?[/?#][^\s"'<>]+/gi],
  ['SECRET', /\bhttps?:\/\/[^\s"'<>/?#]+\/api\/v1\/client\/subscribe(?:[/?#][^\s"'<>]*)?/gi],
  ['SECRET', /\b(?:set-)?cookie\s*:\s*[^\r\n]+/gi],
  ['SECRET', /\bsession(?:["']\s*:\s*["']|\s*=\s*["']?)[^\s"',;}<>]+/gi],
  [
    'SECRET',
    /\b(?:x-auth-session|sid|session[_-]?(?:cookie|id|token)|(?:x[_-]?)?csrf(?:[_-]?token)?|xboard[_-]?(?:token|authorization)|(?:subscribe|subscription)[_-]?(?:url|token)|auth[_-]?data|refresh[_-]?token|authorization|sync[_-]?code|token)["']?\s*[:=：]\s*["']?(?:(?:bearer|basic)\s+)?[^\s"',;}<>]+/gi,
  ],
  ['KEY', /\bsk-[\w.-]+/gi],
  [
    'SECRET',
    /\b(?:bearer|basic)\s+[^\s,;"']+|(?:api[_-]?key|auth[_-]?token|access[_-]?token|password|secret|token)["']?\s*[:=]\s*["']?(?!\[REDACTED_)[\w+./=-]{6,}/gi,
  ],
  [
    'ID',
    /(?<!\d)[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g,
  ],
  ['CARD', /(?<!\d)(?:[1-9]\d{12,18}|\d{4}(?:[ -]\d{4}){3}(?:[ -]\d{1,3})?)(?!\d)/g],
  ['PHONE', /(?<!\d)(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)/g],
]
// This subset is safe to apply to metadata as well. PII heuristics stay
// confined to free text so numeric IDs and millisecond timestamps survive.
function containers(text: string) {
  for (const [kind, pattern] of rules) {
    if (kind === 'KEY') break
    text = text.replace(pattern, kind === 'PEM' ? '[已隐藏私钥]' : '[已隐藏凭据]')
  }
  return text
}
// Preserve ordinary percent-encoded prose. Drop a whole encoded URL/field if a
// decoding layer would expose an account credential, including nested redirects.
function encodedSecrets(text: string, mask: () => string) {
  if (!/%[a-f\d]{2}/i.test(text)) return text
  return text.replace(/[^\s"'<>]+/g, (part) => {
    let value = part
    for (let i = 0; i < 4 && /%[a-f\d]{2}/i.test(value); i++) {
      value = value.replace(/%([a-f\d]{2})/gi, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      )
      if (
        containers(value) !== value ||
        /\bsk-[\w.-]+|\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password)\s*[:=]/i.test(
          value,
        )
      )
        return mask()
    }
    return part
  })
}
export function redactContainers(text: string) {
  return containers(encodedSecrets(text, () => '[已隐藏凭据]'))
}
function entropy(token: string) {
  const counts = new Map<string, number>()
  for (const c of token) counts.set(c, (counts.get(c) ?? 0) + 1)
  let h = 0
  for (const count of counts.values()) {
    const p = count / token.length
    h -= p * Math.log2(p)
  }
  return h
}
export function privacyScan() {
  const hits = new Map<SensitiveCategory, number>()
  const replace = (kind: SensitiveCategory) => {
    const i = (hits.get(kind) ?? 0) + 1
    hits.set(kind, i)
    return '[REDACTED_' + kind + '_' + i + ']'
  }
  function redact(text: string) {
    text = encodedSecrets(text, () => replace('SECRET'))
    for (const [kind, pattern] of rules) text = text.replace(pattern, () => replace(kind))
    return text.replace(
      /\b(?:credential|private[_-]?token|client[_-]?secret|auth)\s*[:=]\s*["']?([a-z0-9+/_=-]{20,512})/gi,
      (all, key: string) => (entropy(key) >= 3.5 ? replace('SECRET') : all),
    )
  }
  function attachments(files?: Attachment[]): Attachment[] | undefined {
    return files?.map((a) =>
      a.kind === 'text'
        ? { ...a, name: redact(a.name), text: redact(a.text) }
        : { ...a, name: redact(a.name) },
    )
  }
  return { hits, redact, attachments }
}
export function redactPrivate(text: string) {
  return privacyScan().redact(text)
}

export function budgetLevel(used: number, limit: number) {
  if (limit <= 0 || !Number.isFinite(used)) return 0
  // Summed lane charges can land a few ULPs below an exact decimal limit.
  const ratio = used / limit + Number.EPSILON * 8
  return ratio >= 1 ? 100 : ratio >= 0.8 ? 80 : 0
}
export function needsReview(
  tokens: number,
  dollars: number,
  settings: { turnLimit: number; contextLimit: number },
) {
  return (
    (settings.turnLimit > 0 && dollars > settings.turnLimit) ||
    (settings.contextLimit > 0 && tokens > settings.contextLimit)
  )
}
