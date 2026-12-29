import { lazy, Suspense, useEffect, useState } from 'react'
import { Database, Download, FolderLock } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import type { ExportFormat } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { SectionTitle } from '../shared'
import type { SettingsFilter } from './settingsIndex'

const ArchivePanel = lazy(() => import('./ArchivePanel'))
const SyncPanel = lazy(() => import('./SyncPanel').then((m) => ({ default: m.SyncPanel })))
export function DataPanel({ filter: { row } }: { filter: SettingsFilter }) {
  const { gateway } = useShell()
  return (
    <>
      <div {...row('export')}>
        <QuickExport />
      </div>
      <section {...row('backup')} className="panel padded stack">
        <SectionTitle title="本机迁移与完整备份" icon={FolderLock} />
        <p className="subtle">换机时可用独立口令备份全库，也可导入 ChatGPT 或 Claude 的会话。</p>
        <Suspense fallback={<small role="status">正在载入迁移工具…</small>}>
          <ArchivePanel key={gateway.profileId + gateway.demo + gateway.historyScope} />
        </Suspense>
      </section>
      <div {...row('sync')}>
        <Suspense fallback={<small role="status">正在载入加密同步…</small>}>
          <SyncPanel
            key={JSON.stringify([gateway.historyScope, gateway.demo, gateway.account?.user.id])}
          />
        </Suspense>
      </div>
    </>
  )
}

function QuickExport() {
  const { adapter, notify, gateway } = useShell()
  const [count, setCount] = useState<number>()
  useEffect(() => {
    let active = true
    const refresh = () =>
      void adapter.localDb
        .countConversations()
        .then((total) => {
          if (active) setCount(total)
        })
        .catch(() => notify('读取会话失败'))
    refresh()
    window.addEventListener('astelume:history', refresh)
    return () => {
      active = false
      window.removeEventListener('astelume:history', refresh)
    }
  }, [adapter, notify])
  async function download(format: ExportFormat) {
    try {
      const text = await adapter.localDb.exportConversations(format)
      if (gateway.containsSecret(text)) throw new Error()
      const extension = format === 'json' ? 'json' : 'md'
      const filename = 'astelume-' + new Date().toISOString().slice(0, 10) + '.' + extension
      if (adapter.shell.saveExport) {
        const saved = await adapter.shell.saveExport(filename, text)
        if (saved) notify('会话已导出')
        return
      }
      const url = URL.createObjectURL(
        new Blob([text], {
          type: format === 'json' ? 'application/json' : 'text/markdown;charset=utf-8',
        }),
      )
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      notify('已请求下载会话')
    } catch {
      notify('导出失败，请检查存储权限')
    }
  }
  return (
    <section className="panel padded">
      <SectionTitle title="快速导出" icon={Database}>
        <span className="tag">{count ?? '—'} 个会话</span>
      </SectionTitle>
      <div className="stack">
        <p className="subtle">
          将本机已保存的会话、推理过程和用量导出为明文 JSON 或 Markdown，请妥善保管。
        </p>
        <div className="row export-controls">
          <OpticalButton onClick={() => void download('json')}>
            <Download size={15} />
            导出 JSON
          </OpticalButton>
          <OpticalButton onClick={() => void download('markdown')}>
            <Download size={15} />
            导出 Markdown
          </OpticalButton>
        </div>
      </div>
    </section>
  )
}

export function RendererCache() {
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const { adapter } = useShell()
  if (adapter.runtime.startsWith('tauri-') || !('serviceWorker' in navigator))
    return (
      <p className="subtle">
        {adapter.runtime.startsWith('tauri-')
          ? '桌面客户端随安装包提供渲染资源，无需手动缓存。'
          : '当前浏览器不支持离线缓存。'}
      </p>
    )
  async function prepare() {
    setState('loading')
    const channel = new MessageChannel()
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 120_000)
      channel.port1.onmessage = (event) => {
        clearTimeout(timer)
        resolve(event.data?.ok === true)
      }
      void navigator.serviceWorker
        .getRegistration()
        .then((registration) => {
          if (!registration?.active) throw new Error()
          registration.active.postMessage('astelume:prepare-renderers', [channel.port2])
        })
        .catch(() => {
          clearTimeout(timer)
          resolve(false)
        })
    })
    channel.port1.close()
    setState(ok ? 'ready' : 'failed')
  }
  return (
    <div className="stack">
      <p className="subtle">
        公式、图表、文档解析和网页预览默认按需下载。离线前可一次缓存当前版本的全部渲染资源。
      </p>
      <div>
        <OpticalButton disabled={state === 'loading'} onClick={() => void prepare()}>
          <Download size={15} />
          {state === 'loading' ? '正在缓存…' : '准备离线渲染资源'}
        </OpticalButton>
      </div>
      {state === 'ready' && <small role="status">当前版本的离线渲染资源已就绪</small>}
      {state === 'failed' && (
        <small role="alert">未能完整缓存，请检查网络或浏览器可用空间后重试。</small>
      )}
    </div>
  )
}
