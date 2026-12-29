import { useRef, useState } from 'react'
import { FileUp, FolderDown, Lock } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import { defaultLane, sampleCatalog } from '@astelume/core-sdk'
import {
  archiveLimit,
  exportLibrary,
  previewArchive,
  installArchive,
  type Archive,
} from '@astelume/platform-bridge/archive'
import { useShell } from '../context'
import { exportFile } from '../exportFile'

export default function ArchivePanel() {
  const { adapter, gateway, notify } = useShell()
  const [busy, wait] = useState(false)
  const [preview, show] = useState<Archive>()
  const [error, fail] = useState('')
  const secret = useRef<HTMLInputElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const demo = gateway.demo
  const model = (gateway.sessionModels ?? (demo ? sampleCatalog.models : gateway.catalog.models))[0]
  function take() {
    const passphrase = secret.current?.value ?? ''
    if (secret.current) secret.current.value = ''
    return passphrase
  }
  async function backup() {
    if (busy) return
    fail('')
    wait(true)
    try {
      const passphrase = take()
      if (
        passphrase.trim().length < 12 ||
        passphrase.length > 256 ||
        gateway.containsSecret(passphrase)
      ) {
        fail('请使用 12 至 256 个字符的独立备份口令。')
        return
      }
      const data = await exportLibrary(adapter, localStorage, passphrase, gateway.containsSecret)
      if (
        await exportFile(
          adapter,
          'astelume-library-' + new Date().toISOString().slice(0, 10) + '.json',
          data,
          'application/json',
        )
      )
        notify('已生成本地备份')
    } catch {
      fail('备份未完成。请核对存储权限、备份大小和敏感字段。')
    } finally {
      wait(false)
    }
  }
  async function read(f: File) {
    if (busy) return
    show(undefined)
    fail('')
    wait(true)
    try {
      if (f.size > archiveLimit) throw new Error()
      const passphrase = take()
      show(
        await previewArchive(
          await f.text(),
          passphrase,
          {
            ...defaultLane(model?.id ?? 'default', model),
            group: 'auto',
            source: demo ? 'demo' : 'live',
            gateway: demo ? undefined : gateway.historyScope,
          },
          gateway.redact,
          gateway.containsSecret,
        ),
      )
    } catch {
      fail('无法预览。请检查文件格式、大小或备份口令。加密包需先填写口令再选择文件。')
    } finally {
      wait(false)
    }
  }
  async function restore() {
    if (!preview || busy) return
    fail('')
    wait(true)
    try {
      await installArchive(preview, adapter, localStorage)
      notify('已导入 ' + preview.conversations.length + ' 个会话')
      for (const event of ['history', 'preferences', 'workspace-reload', 'index'])
        window.dispatchEvent(new Event('astelume:' + event))
      show(undefined)
    } catch {
      fail('未能完整导入，请检查可用空间并核对本地记录。')
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack">
      <small>
        全库备份包含所有工作区的会话、附件、版本、项目与知识库原文。不会导出凭据或工具授权。恢复时重建本地索引，需重新选择向量检索和资料引用。文件上限
        128 MB。
      </small>
      <label className="field">
        <span className="row">
          <Lock size={14} />
          独立备份口令
        </span>
        <input
          ref={secret}
          autoComplete="new-password"
          type="password"
          disabled={busy}
          className="input"
          maxLength={256}
          placeholder="加密或恢复加密文件前填写，至少 12 个字符"
        />
      </label>
      <OpticalButton disabled={busy} onClick={() => void backup()}>
        <FolderDown size={16} />
        导出加密全库备份
      </OpticalButton>
      <small>
        可导入 ChatGPT conversations.json、Claude 导出、Markdown、JSON
        或本应用备份。第三方记录加入当前{demo ? '演示工作区' : '配置 · ' + gateway.profileName}
        ，备份按原工作区恢复。均创建副本。
      </small>
      <input
        ref={file}
        aria-label="选择会话文件"
        hidden
        type="file"
        accept=".json,.md,.markdown"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void read(f)
        }}
      />
      <OpticalButton disabled={busy} onClick={() => file.current?.click()}>
        <FileUp size={16} />
        导入会话或恢复备份
      </OpticalButton>
      {busy && <small role="status">正在本机处理…</small>}
      {error && (
        <small className="signal" role="alert">
          {error}
        </small>
      )}
      {preview && (
        <section className="pro-review" aria-label="导入预览">
          <strong>
            预览 · {preview.conversations.length} 个会话 ·{' '}
            {preview.conversations.reduce((n, c) => n + c.messages.length, 0)} 条消息
          </strong>
          <small>
            {preview.projects.length} 个项目 ·{' '}
            {preview.projects.reduce((n, p) => n + p.documents.length, 0)} 份文档
          </small>
          {preview.conversations.slice(0, 4).map((c) => (
            <p key={c.id}>
              {c.title} · {c.messages.length} 条
            </p>
          ))}
          <small>仅导入可信来源。继续对话前请检查系统提示和历史内容。</small>
          <div className="row wrap">
            <OpticalButton variant="primary" disabled={busy} onClick={() => void restore()}>
              确认导入本机
            </OpticalButton>
            <OpticalButton disabled={busy} onClick={() => show(undefined)}>
              取消导入
            </OpticalButton>
          </div>
        </section>
      )}
    </div>
  )
}
