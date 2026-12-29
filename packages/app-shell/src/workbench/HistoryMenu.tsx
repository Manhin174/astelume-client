import { useState } from 'react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { FileJson, FileText, ImageDown, Pencil, Pin, Printer, Star, Trash2 } from 'lucide-react'
import type { ConversationSummary } from '@astelume/core-sdk'
import { useShell } from '../context'
import { exportFile } from '../exportFile'
import { SelectField } from '../shared'
import type { Chat } from './useConversations'
import type { Excerpt } from './shareImage'

export default function HistoryMenu({
  chat,
  row: c,
  close,
  setRenaming,
  setTarget,
  setExcerpt,
}: {
  chat: Chat
  row: ConversationSummary
  close: () => void
  setRenaming: (id: string) => void
  setTarget: (rows: ConversationSummary[]) => void
  setExcerpt: (excerpt: Excerpt) => void
}) {
  const { adapter, gateway, notify } = useShell()
  async function print(id: string) {
    close()
    try {
      const row = await adapter.localDb.getConversation(id)
      if (!row || gateway.containsSecret(JSON.stringify(row))) throw new Error()
      await (await import('./print')).printConversation(row)
    } catch {
      notify('无法打开打印预览，请检查系统打印服务')
    }
  }
  async function download(id: string, format: 'json' | 'markdown') {
    try {
      const row = format === 'markdown' ? await adapter.localDb.getConversation(id) : undefined
      const data = row
        ? (await import('@astelume/platform-bridge/archive')).conversationMarkdown(row)
        : await adapter.localDb.exportConversations(format, id)
      if (gateway.containsSecret(data)) throw new Error()
      await exportFile(
        adapter,
        'astelume-' + id + (format === 'json' ? '.json' : '.md'),
        data,
        format === 'json' ? 'application/json' : 'text/markdown',
      )
      close()
    } catch {
      notify('导出会话失败')
    }
  }
  async function image(id: string) {
    close()
    try {
      const row = chat.current.id === id ? chat.current : await adapter.localDb.getConversation(id)
      if (!row) throw new Error()
      setExcerpt({ title: row.title, messages: row.messages })
    } catch {
      notify('未能载入此会话')
    }
  }
  return (
    <div className="history-controls">
      <button
        type="button"
        onClick={() => {
          void chat.organize(c, { pinned: !c.pinned })
          close()
        }}
      >
        <Pin size={14} />
        {c.pinned ? '取消置顶' : '置顶'}
      </button>
      <button
        type="button"
        onClick={() => {
          void chat.organize(c, { starred: !c.starred })
          close()
        }}
      >
        <Star size={14} />
        {c.starred ? '取消星标' : '星标'}
      </button>
      <button
        type="button"
        onClick={() => {
          setRenaming(c.id)
          close()
        }}
      >
        <Pencil size={14} />
        重命名
      </button>
      <button
        type="button"
        onClick={() => {
          setTarget([c])
          close()
        }}
      >
        <Trash2 size={14} />
        删除
      </button>
      <button
        type="button"
        aria-label="导出单会话 Markdown"
        onClick={() => void download(c.id, 'markdown')}
      >
        <FileText size={14} />
        Markdown
      </button>
      <button type="button" aria-label="打印或导出 PDF" onClick={() => void print(c.id)}>
        <Printer size={14} />
        打印 / PDF
      </button>
      <button
        type="button"
        aria-label="导出单会话 JSON"
        onClick={() => void download(c.id, 'json')}
      >
        <FileJson size={14} />
        JSON
      </button>
      <button type="button" aria-label="导出会话长图" onClick={() => void image(c.id)}>
        <ImageDown size={14} />
        长图 PNG
      </button>
      <SelectField
        label="所属项目"
        value={c.projectId ?? ''}
        options={[
          { value: '', label: '未归类' },
          ...chat.projects.map((p) => ({ value: p.id, label: p.name })),
        ]}
        onChange={(v) => {
          void chat.organize(c, { projectId: v || undefined })
          close()
        }}
      />
    </div>
  )
}

export function Rename({
  value,
  save,
  close,
}: {
  value: string
  save: (name: string) => void
  close: () => void
}) {
  const [name, setName] = useState(value)
  function commit() {
    if (name.trim() && name.trim() !== value) save(name.trim())
    close()
  }
  return (
    <input
      className="input rename-field"
      autoFocus
      onFocus={(e) => e.target.select()}
      aria-label="会话标题"
      value={name}
      maxLength={150}
      onChange={(e) => setName(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          close()
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        }
      }}
    />
  )
}

export function DeleteHistory({
  target,
  confirm,
  close,
}: {
  target: ConversationSummary[]
  confirm: () => void
  close: () => void
}) {
  return (
    <ModalDrawer
      mode="modal"
      title="删除会话"
      onClose={close}
      footer={
        <>
          <OpticalButton onClick={close}>取消</OpticalButton>
          <OpticalButton variant="danger" onClick={confirm}>
            确认删除
          </OpticalButton>
        </>
      }
    >
      将从本机删除
      <strong> {target.length} 条会话</strong>
      {target.length === 1 && '「' + target[0]!.title + '」'}
      及其全部消息。8 秒内可撤销，生成中的会话会自动跳过。
    </ModalDrawer>
  )
}
