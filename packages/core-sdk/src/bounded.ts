export async function boundedBytes(res: Response, max: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!res.body || Number(res.headers.get('content-length')) > max) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error('响应为空或过大')
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if ((length += value.length) > max) throw new Error('响应过大')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const output = new Uint8Array(length)
  let start = 0
  for (const chunk of chunks) {
    output.set(chunk, start)
    start += chunk.length
  }
  return output
}
