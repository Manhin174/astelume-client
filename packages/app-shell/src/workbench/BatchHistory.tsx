import { useState } from 'react'
import { OpticalButton, OpticalCheckbox } from '@astelume/ui-kit'
import type { ConversationSummary } from '@astelume/core-sdk'
import { useShell } from '../context'
import { exportFile } from '../exportFile'
import { SelectField } from '../shared'
import type { Chat } from './useConversations'
import { eligibleRows } from './historyActions'

export function BatchHistory({
  chat,
  rows,
  busy,
  setBusy,
  selected,
  setSelected,
  done,
  remove,
}: {
  chat: Chat
  rows: ConversationSummary[]
  busy: boolean
  setBusy: (busy: boolean) => void
  selected: string[]
  setSelected: (rows: string[]) => void
  done: () => void
  remove: (rows: ConversationSummary[]) => void
}) {
  const { adapter, gateway, notify } = useShell()
  const [project, setProject] = useState('')
  const skip = chat.unavailable
  const available = eligibleRows(rows, skip)
  const running = rows.filter((c) => chat.active.current.has(c.id)).length
  const blocked = rows.length - available.length - running
  const selection = new Set(selected)
  const chosen = available.filter((c) => selection.has(c.id))
  const disabled = busy || !chosen.length
  async function action(type: 'star' | 'pin' | 'unpin' | 'move' | 'json' | 'markdown') {
    if (disabled) return
    setBusy(true)
    try {
      const batch = eligibleRows(chosen, skip)
      if (type !== 'json' && type !== 'markdown') {
        const patch =
          type === 'move'
            ? { projectId: project || undefined }
            : type === 'star'
              ? { starred: true }
              : { pinned: type === 'pin' }
        const failed = []
        for (const c of batch) {
          if (
            (type === 'pin' && c.pinned) ||
            (type === 'unpin' && !c.pinned) ||
            (type === 'star' && c.starred) ||
            (type === 'move' && (c.projectId ?? '') === project)
          )
            continue
          if (skip(c.id) || !(await chat.organize(c, patch))) failed.push(c.id)
        }
        if (failed.length) {
          setSelected(failed)
          notify(failed.length + ' 条会话未更新，请检查后重试', { tone: 'caution' })
          return
        }
      } else {
        const json = type === 'json'
        const parts: string[] = []
        for (const c of batch) {
          const row = await adapter.localDb.getConversation(c.id)
          if (
            !row ||
            row.id !== c.id ||
            row.revision !== c.revision ||
            skip(c.id) ||
            row.gateway !== chat.current.gateway ||
            row.source !== chat.current.source
          )
            throw new Error()
          const text = json
            ? await adapter.localDb.exportConversations('json', c.id)
            : (await import('@astelume/platform-bridge/archive')).conversationMarkdown(row)
          if (gateway.containsSecret(text)) throw new Error()
          parts.push(text)
        }
        if (!parts.length) throw new Error()
        const content = json
          ? JSON.stringify(
              parts.flatMap((s) => JSON.parse(s)),
              null,
              2,
            )
          : parts.join('\n\n---\n\n')
        if (
          !(await exportFile(
            adapter,
            'astelume-conversations-' +
              new Date().toISOString().slice(0, 10) +
              '-' +
              parts.length +
              (json ? '.json' : '.md'),
            content,
            json ? 'application/json' : 'text/markdown;charset=utf-8',
          ))
        )
          return
      }
      done()
    } catch {
      notify('批量操作未完成，请检查会话及存储权限', { tone: 'negative' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="batch-history">
      <div className="spread">
        <OpticalCheckbox
          aria-label="全选当前列表"
          checked={!!chosen.length && chosen.length === available.length}
          indeterminate={!!chosen.length && chosen.length < available.length}
          disabled={!available.length || busy}
          onChange={(checked) => setSelected(checked ? available.map((c) => c.id) : [])}
        >
          全选 · {chosen.length}
        </OpticalCheckbox>
        <OpticalButton
          variant="ghost"
          disabled={busy || !available.length}
          onClick={() =>
            setSelected(available.filter((row) => !selection.has(row.id)).map((row) => row.id))
          }
        >
          反选
        </OpticalButton>
      </div>
      <div className="row">
        <SelectField
          label="移入项目"
          value={project}
          disabled={busy}
          onChange={setProject}
          options={[
            { value: '', label: '未归类' },
            ...chat.projects.map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
        <OpticalButton disabled={disabled} onClick={() => void action('move')}>
          移入
        </OpticalButton>
      </div>
      <div className="batch-actions">
        <OpticalButton
          disabled={disabled || chosen.every((c) => c.pinned)}
          onClick={() => void action('pin')}
        >
          批量置顶
        </OpticalButton>
        <OpticalButton
          disabled={disabled || !chosen.some((c) => c.pinned)}
          onClick={() => void action('unpin')}
        >
          取消置顶
        </OpticalButton>
        <OpticalButton disabled={disabled} onClick={() => void action('star')}>
          批量星标
        </OpticalButton>
        <OpticalButton disabled={disabled} variant="danger" onClick={() => remove(chosen)}>
          批量删除
        </OpticalButton>
        <OpticalButton
          disabled={disabled}
          aria-label="批量导出 JSON"
          onClick={() => void action('json')}
        >
          导出 JSON
        </OpticalButton>
        <OpticalButton
          disabled={disabled}
          aria-label="批量导出 Markdown"
          onClick={() => void action('markdown')}
        >
          导出 Markdown
        </OpticalButton>
      </div>
      {running > 0 && <small>已跳过 {running} 条生成中的会话</small>}
      {blocked > 0 && <small>已跳过 {blocked} 条待处理的会话</small>}
    </div>
  )
}
