import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Play, X } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import type { Engine, Result } from './runner'
import { useShell } from '../context'

export function engineFor(language: string): Engine | undefined {
  if (/^(js|javascript|mjs|node)$/i.test(language)) return 'js'
  if (/^(py|python|python3)$/i.test(language)) return 'python'
  if (/^(html?|html-chart|chart)$/i.test(language)) return 'html'
}
export function RunBlock({ code, language }: { code: string; language: string }) {
  const engine = engineFor(language)
  const { gateway } = useShell()
  const frame = useRef<HTMLIFrameElement>(null)
  const task = useRef<AbortController | undefined>(undefined)
  const [busy, wait] = useState(false)
  const [result, set] = useState<Result>()
  useEffect(() => {
    set(undefined)
    wait(false)
    return () => {
      task.current?.abort()
      task.current = undefined
    }
  }, [code, engine])
  if (!engine) return null
  async function start() {
    if (!engine || busy || (task.current && !task.current.signal.aborted)) return
    const abort = new AbortController()
    task.current = abort
    flushSync(() => {
      set(undefined)
      wait(true)
    })
    const timeout = setTimeout(() => {
      if (task.current === abort) {
        abort.abort()
        wait(false)
        set({ unavailable: true })
      }
    }, 45000)
    try {
      const { run } = await import('./runner')
      if (abort.signal.aborted || !frame.current) return
      const output = await run(frame.current, engine, code, abort.signal)
      if (!abort.signal.aborted) set(output)
    } catch {
      if (!abort.signal.aborted) set({ unavailable: true })
    } finally {
      clearTimeout(timeout)
      if (task.current === abort) {
        task.current = undefined
        wait(false)
      }
    }
  }
  function close() {
    task.current?.abort()
    task.current = undefined
    set(undefined)
    wait(false)
  }
  const max = Math.max(1, ...(result?.values ?? []).map(Math.abs))
  return (
    <div className="sandbox-run">
      <div className="row wrap">
        {busy ? (
          <OpticalButton onClick={close}>停止运行</OpticalButton>
        ) : (
          <OpticalButton variant="ghost" title="Run in Sandbox" onClick={() => void start()}>
            <Play size={14} />
            在沙箱运行
          </OpticalButton>
        )}
        <small>
          {engine === 'python'
            ? 'Python · 首次点击按需加载本地 Pyodide 约 14 MB'
            : engine === 'js'
              ? 'JavaScript · 2.5 秒限制 · 支持 chart([1,2,3])'
              : 'HTML · 隔离预览'}
        </small>
        {!!result && (
          <OpticalButton variant="ghost" iconOnly aria-label="关闭运行结果" onClick={close}>
            <X size={14} />
          </OpticalButton>
        )}
      </div>
      {busy && (
        <iframe
          hidden
          ref={frame}
          sandbox="allow-scripts"
          title="隔离执行环境"
          referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'"
        />
      )}
      {busy && <small role="status">正在准备并运行隔离环境…</small>}
      {result &&
        (result.html ? (
          <iframe
            sandbox="allow-scripts"
            srcDoc={result.html}
            referrerPolicy="no-referrer"
            title="沙箱视觉输出"
            allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'"
          />
        ) : (
          <div className="sandbox-result" role="status">
            <strong>
              {result.timeout
                ? '运行超时，已终止'
                : result.unavailable
                  ? engine === 'python'
                    ? '本地 Pyodide 尚未缓存或不可用。请联网后点击重试。'
                    : '本地沙箱不可用，请检查离线资源或代码长度。'
                  : result.failed
                    ? '执行失败'
                    : '运行结果'}
            </strong>
            {!!result.text && <pre>{gateway.redact(result.text)}</pre>}
            {!!result.values?.length && (
              <svg
                viewBox="0 0 400 180"
                role="img"
                aria-label={'沙箱图表 ' + result.values.join(', ')}
              >
                {result.values.map((n, i, a) => {
                  const width = 394 / a.length
                  const height = (Math.abs(n) / max) * 85
                  return (
                    <rect
                      key={i}
                      x={3 + i * width}
                      width={width * 0.85}
                      y={n < 0 ? 90 : 90 - height}
                      height={height}
                      rx={2}
                      fill="var(--action)"
                    >
                      <title>{n}</title>
                    </rect>
                  )
                })}
              </svg>
            )}
          </div>
        ))}
    </div>
  )
}
