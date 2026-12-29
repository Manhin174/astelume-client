import frame from './runner-frame.js?raw'
import worker from './runner-worker.js?raw'
import './runner.css'

export type Engine = 'js' | 'python' | 'html'
export type Result = {
  text?: string
  values?: number[]
  failed?: boolean
  timeout?: boolean
  unavailable?: boolean
  html?: string
}
export async function runnerDocument() {
  const code = frame.replace(/\r\n/g, '\n')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest)))
  const policy =
    "default-src 'none'; script-src 'sha256-" +
    hash +
    "' 'wasm-unsafe-eval'; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'"
  return (
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"></head><body><script>' +
    code +
    '</script></body></html>'
  )
}

export async function run(
  frame: HTMLIFrameElement,
  engine: Engine,
  source: string,
  signal: AbortSignal,
): Promise<Result> {
  if (source.length > 100000 || frame.getAttribute('sandbox') !== 'allow-scripts') throw new Error()
  if (engine === 'html') {
    const { preview } = await import('./preview')
    const item = await preview({
      id: 'local',
      kind: 'html',
      title: 'HTML',
      language: 'html',
      source,
      messageId: 'local',
      version: 0,
      filename: 'local.html',
    })
    return { html: item.html }
  }
  const { program, resources } =
    engine === 'python'
      ? await (await import('./pyodideAssets')).python(source, signal)
      : {
          program: 'async function executeGuest(){\n"use strict";\n' + source + '\n}\n',
          resources: undefined,
        }
  const document = await runnerDocument()
  if (signal.aborted) throw new Error()
  return new Promise<Result>((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const timer = setTimeout(() => finish({ timeout: true }), engine === 'python' ? 24000 : 4500)
    const stop = () => finish({ failed: true })
    function finish(data: Result) {
      clearTimeout(timer)
      port1.close()
      port2.close()
      frame.onload = null
      frame.removeAttribute('srcdoc')
      signal.removeEventListener('abort', stop)
      resolve(data)
    }
    signal.addEventListener('abort', stop, { once: true })
    port1.onmessage = (e) => finish(e.data)
    frame.onload = () => {
      frame.onload = null
      if (!frame.contentWindow) {
        finish({ unavailable: true })
        return
      }
      // Opaque origins require '*'. Send only the source selected for this run
      // and local public runtime bytes, with a fresh one-use result port.
      frame.contentWindow.postMessage({ program: program + '\n' + worker, resources }, '*', [
        port2,
        ...(resources?.files ?? []),
      ])
    }
    frame.srcdoc = document
  })
}
