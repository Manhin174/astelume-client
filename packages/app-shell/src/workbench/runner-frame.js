// Static CSP-hashed dispatcher running only inside a sandboxed, opaque frame.
// A dedicated port binds results to this frame and this invocation.
;(() => {
  'use strict'
  document.currentScript?.remove()
  function start(event) {
    if (event.source !== parent || !event.ports[0] || typeof event.data?.program !== 'string')
      return
    removeEventListener('message', start)
    const port = event.ports[0]
    let worker
    let timer
    let url
    function finish(result) {
      clearTimeout(timer)
      worker?.terminate()
      if (url) URL.revokeObjectURL(url)
      port.postMessage(result)
      port.close()
    }
    try {
      const { program, resources } = event.data
      url = URL.createObjectURL(new Blob([program], { type: 'text/javascript' }))
      worker = new Worker(url)
      worker.onmessage = ({ data }) => {
        const values = Array.isArray(data?.values)
          ? data.values.slice(0, 128).filter(Number.isFinite)
          : []
        const text = typeof data?.text === 'string' ? data.text.slice(0, 32768) : ''
        finish({ text, values, failed: !!data?.failed })
      }
      worker.onerror = (e) => {
        e.preventDefault()
        finish({ failed: true, text: '代码无法执行，请检查语法或本地运行环境。' })
      }
      timer = setTimeout(() => finish({ timeout: true }), resources ? 20000 : 2500)
      if (resources) worker.postMessage(resources, resources.files)
    } catch {
      finish({ unavailable: true })
    }
  }
  addEventListener('message', start)
})()
