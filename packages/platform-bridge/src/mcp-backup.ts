import { mcpCatalog, type McpCatalog } from '@astelume/core-sdk'

const format = 'astelume.mcp.v1'
import { encryptEnvelope, decryptEnvelope } from './backup-envelope'
const limit = 1_048_576

export async function encryptMcpBackup(data: McpCatalog, passphrase: string) {
  return encryptEnvelope(format, limit, mcpCatalog(data), passphrase)
}
export async function decryptMcpBackup(text: string, passphrase: string): Promise<McpCatalog> {
  try {
    const raw = await decryptEnvelope(format, limit, text, passphrase)
    const catalog = mcpCatalog(raw)
    if (JSON.stringify(catalog) !== JSON.stringify(raw)) throw new Error()
    return catalog
  } catch {
    throw new Error('备份包无法验证，请检查口令、来源和文件完整性')
  }
}
