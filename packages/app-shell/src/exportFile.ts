import type { PlatformAdapter } from '@astelume/platform-bridge'
import { redactCredentials } from '@astelume/core-sdk'

export async function exportFile(
  adapter: PlatformAdapter,
  name: string,
  data: string,
  type: string,
) {
  // Some names include imported history IDs. Only pass a plain basename to the native picker.
  if (
    !name ||
    name.length > 255 ||
    /[\\/:*?"<>|\p{Cc}\p{Cf}]|[. ]$/u.test(name) ||
    redactCredentials(name) !== name
  )
    throw new Error('文件名无效')
  if (adapter.shell.saveExport) return adapter.shell.saveExport(name, data)
  const url = URL.createObjectURL(new Blob([data], { type }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = name
    document.body.append(link)
    link.click()
    link.remove()
    return true
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
