// Imported only from the explicit Python run action, never during shell or
// renderer preparation. Service worker caches only build-owned resource URLs.
import loader from 'pyodide/pyodide.js?url'
import runtime from 'pyodide/pyodide.asm.js?url'
import wasm from 'pyodide/pyodide.asm.wasm?url'
import stdlib from 'pyodide/python_stdlib.zip?url'
import lock from 'pyodide/pyodide-lock.json?url'

async function local(url: string, signal: AbortSignal) {
  if (new URL(url, location.href).origin !== location.origin) throw new Error()
  const r = await fetch(url, {
    signal,
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  })
  if (!r.ok || r.redirected) throw new Error()
  return r.arrayBuffer()
}
export async function python(source: string, signal: AbortSignal) {
  const [a, b, ...files] = await Promise.all(
    [loader, runtime, wasm, stdlib, lock].map((url) => local(url, signal)),
  )
  const decoder = new TextDecoder()
  if (new Uint8Array(files[0]!)[1] !== 97 || new Uint8Array(files[1]!)[0] !== 80) throw new Error()
  return {
    program: decoder.decode(a) + '\n' + decoder.decode(b) + '\n',
    resources: { source, files },
  }
}
