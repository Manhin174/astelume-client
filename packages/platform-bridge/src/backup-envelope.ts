const iterations = 600_000
function invalid(): never {
  throw new Error('备份包无法验证，请检查口令、来源和文件完整性')
}
function encode(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}
function decode(raw: unknown, limit: number, length?: number) {
  if (typeof raw !== 'string' || raw.length > limit) return invalid()
  const bytes = atob(raw)
  const data = new Uint8Array(bytes.length)
  for (let i = 0; i < data.length; i++) data[i] = bytes.charCodeAt(i)
  if ((length !== undefined && data.length !== length) || encode(data) !== raw) return invalid()
  return data
}
function parameters(format: string, iv: Uint8Array<ArrayBuffer>) {
  return { name: 'AES-GCM', iv, tagLength: 128, additionalData: new TextEncoder().encode(format) }
}
async function derive(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  if (!crypto.subtle || passphrase.trim().length < 12 || passphrase.length > 256) return invalid()
  const raw = new TextEncoder().encode(passphrase)
  try {
    const material = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey'])
    return await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  } finally {
    raw.fill(0)
  }
}

export async function encryptEnvelope(
  format: string,
  limit: number,
  data: unknown,
  passphrase: string,
) {
  const payload = new TextEncoder().encode(JSON.stringify(data))
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  let encrypted: ArrayBuffer
  try {
    const key = await derive(passphrase, salt)
    encrypted = await crypto.subtle.encrypt(parameters(format, iv), key, payload)
  } finally {
    payload.fill(0)
  }
  const text = JSON.stringify({
    format,
    salt: encode(salt),
    iv: encode(iv),
    encrypted: encode(new Uint8Array(encrypted)),
  })
  if (text.length > limit) return invalid()
  return text
}
export async function decryptEnvelope(
  format: string,
  limit: number,
  text: string,
  passphrase: string,
): Promise<unknown> {
  try {
    if (text.length > limit) return invalid()
    const envelope = JSON.parse(text)
    if (envelope?.format !== format || Object.keys(envelope).length !== 4) return invalid()
    const salt = decode(envelope.salt, 24, 16)
    const iv = decode(envelope.iv, 16, 12)
    const encrypted = decode(envelope.encrypted, limit)
    const key = await derive(passphrase, salt)
    const data = await crypto.subtle.decrypt(parameters(format, iv), key, encrypted)
    const bytes = new Uint8Array(data)
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } finally {
      bytes.fill(0)
    }
  } catch {
    return invalid()
  }
}
