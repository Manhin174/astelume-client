// This bootstrap runs in a disposable worker owned by the opaque frame.
// No parent message channel, cookies, filesystem, or application objects.
;(() => {
  'use strict'
  const reply = self.postMessage.bind(self)
  let text = ''
  let values = []
  const append = (...args) => {
    if (text.length >= 32768) return
    const line = args
      .map((x) => {
        try {
          return x && typeof x === 'object' ? JSON.stringify(x) : String(x)
        } catch {
          return '[object]'
        }
      })
      .join(' ')
    text = (text + line + '\n').slice(0, 32768)
  }
  function chart(data) {
    values = Array.from(data).slice(0, 128).map(Number).filter(Number.isFinite)
  }
  function fail(e) {
    append(String(e?.message || '执行失败').slice(-1800))
    reply({ failed: true, text })
  }
  function lock() {
    for (const name of [
      'fetch',
      'importScripts',
      'WebSocket',
      'WebTransport',
      'XMLHttpRequest',
      'EventSource',
      'Worker',
      'SharedWorker',
      'BroadcastChannel',
      'indexedDB',
      'caches',
      'postMessage',
      'RTCPeerConnection',
    ]) {
      Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false })
    }
    Object.defineProperty(self, 'console', {
      value: {
        log: append,
        info: append,
        warn: append,
        error: append,
        debug: append,
        table: append,
        dir: append,
      },
    })
    self.chart = chart
  }
  if (typeof self.loadPyodide === 'function') {
    self.onmessage = async ({ data }) => {
      self.onmessage = null
      try {
        const root = 'https://runtime.invalid/'
        const names = ['pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']
        self.fetch = async (url) => {
          const i = names.findIndex((n) => root + n === String(url))
          if (i < 0) throw Error('仅支持本地标准库')
          return new Response(data.files[i], {
            headers: {
              'Content-Type': ['application/wasm', 'application/zip', 'application/json'][i],
            },
          })
        }
        const py = await self.loadPyodide({
          indexURL: root,
          stdout: append,
          stderr: append,
          jsglobals: { chart },
        })
        lock()
        py.globals.set('chart', chart)
        await py.runPythonAsync(data.source)
        reply({ text, values })
      } catch (e) {
        fail(e)
      }
    }
  } else {
    lock()
    Promise.resolve()
      .then(executeGuest)
      .then(() => reply({ text, values }), fail)
  }
})()
