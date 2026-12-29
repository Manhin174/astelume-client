import { useState } from 'react'
import { fuzzyMatch, type Attachment } from '@astelume/core-sdk'
import { OpticalButton } from '@astelume/ui-kit'
import type { Chat } from './useConversations'
import { useShell } from '../context'

export default function FolderPicker({
  chat,
  attach,
  initial,
}: {
  chat: Chat
  attach: (item: Attachment) => void
  initial: string
}) {
  const { adapter } = useShell()
  const [query, set] = useState(initial)
  const [file, choose] = useState('')
  const [range, lines] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const { folder, bind, unbind, projectMount } = chat.tools
  const bridge = adapter.desktop?.folders
  if (!bridge) return null
  async function action(fn: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await fn()
    } catch {
      fail('读取失败，请核对目录、忽略规则及行号范围。')
    } finally {
      wait(false)
    }
  }
  async function read() {
    if (!folder || !file) return
    let text = await bridge!.read(folder.id, file)
    const suffix = range.trim()
    if (suffix) {
      const match = /^(\d+)(?:-(\d+))?$/.exec(suffix)
      if (!match) throw new Error()
      const from = Number(match[1]),
        to = Number(match[2] ?? match[1])
      const rows = text.split(/\r?\n/)
      if (from < 1 || to < from || to > rows.length) throw new Error()
      text = rows.slice(from - 1, to).join('\n')
    }
    attach({ kind: 'text', name: file + (suffix ? ' · L' + suffix : ''), text })
  }
  return (
    <section className="stack">
      <div className="spread wrap">
        <h3>
          {folder?.workspace ? '工作区' : '只读目录'} {folder && '· ' + folder.name}
        </h3>
        {adapter.desktop?.workspace && (
          <OpticalButton disabled={busy} onClick={() => chat.tools.openWorkspace()}>
            打开编码工作区
          </OpticalButton>
        )}
      </div>
      {!folder ? (
        <div className="row wrap">
          <OpticalButton disabled={busy} onClick={() => void action(() => bind(false))}>
            挂载到会话
          </OpticalButton>
          {chat.current.projectId && (
            <OpticalButton disabled={busy} onClick={() => void action(() => bind(true))}>
              挂载到项目
            </OpticalButton>
          )}
        </div>
      ) : (
        <>
          <div className="spread">
            <small>
              {projectMount ? '项目' : '会话'} · {folder.files.length} 个文件
              {folder.truncated ? ' · 已达扫描上限' : ''}
            </small>
            <OpticalButton
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  await unbind()
                  choose('')
                })
              }
            >
              解除目录
            </OpticalButton>
          </div>
          <label className="field">
            查找文件
            <input
              className="input"
              data-autofocus
              value={query}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <div className="model-options folder-files">
            {folder.files
              .filter((f) => fuzzyMatch(f, query))
              .slice(0, 80)
              .map((f) => (
                <button type="button" key={f} aria-pressed={file === f} onClick={() => choose(f)}>
                  {f}
                </button>
              ))}
          </div>
          {file && (
            <>
              <label className="field">
                行范围（可选）
                <input
                  className="input"
                  placeholder="如 12-24"
                  value={range}
                  onChange={(e) => lines(e.target.value)}
                />
              </label>
              <OpticalButton variant="primary" disabled={busy} onClick={() => void action(read)}>
                附加 {file}
              </OpticalButton>
            </>
          )}
        </>
      )}
      <small>仅限本次桌面运行。遵守 .gitignore，跳过密钥、二进制和超大文件。</small>
      {error && (
        <small role="alert" className="signal">
          {error}
        </small>
      )}
    </section>
  )
}
