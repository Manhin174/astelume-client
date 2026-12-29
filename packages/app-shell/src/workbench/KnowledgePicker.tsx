import { lazy, Suspense, type RefObject } from 'react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import type { KnowledgeItem } from '@astelume/platform-bridge'
import { useShell } from '../context'
import type { Chat } from './useConversations'
import type { ComposeAction, Draft } from './Composer'

const FolderPicker = lazy(() => import('./FolderPicker'))
export default function KnowledgePicker({
  chat,
  draft,
  update,
  fill,
  field,
  mounts,
  close,
}: {
  chat: Chat
  draft: Draft
  update: (draft: Draft) => void
  fill: (action: ComposeAction) => void
  field: RefObject<HTMLTextAreaElement | null>
  mounts: KnowledgeItem[]
  close: () => void
}) {
  const { adapter, notify, navigate } = useShell()
  const { text, attachments } = draft
  return (
    <ModalDrawer title="挂载本地资料" mode="modal" onClose={close}>
      <div className="stack">
        <p className="subtle">
          预设插入输入框。参考资料随消息进入本地会话及模型上下文，请先检查敏感内容。
        </p>
        {adapter.desktop?.folders && (
          <Suspense>
            <FolderPicker
              chat={chat}
              initial={text.match(/(?:^|\s)@(\S*)$/)?.[1] ?? ''}
              attach={(item) => {
                if (attachments.length >= 8) {
                  notify('单次最多添加 8 个附件')
                  return
                }
                update({
                  text: text.replace(/(?:^|\s)@\S*$/, '').trimEnd(),
                  attachments: [...attachments, item],
                })
                close()
                field.current?.focus()
              }}
            />
          </Suspense>
        )}
        <div className="model-options">
          {mounts.map((item) => (
            <button
              type="button"
              key={item.id}
              onClick={() => {
                const base = text.trimEnd().replace(/@$/, '')
                if (item.type === 'prompt')
                  fill({ prompt: item.text, prepend: base.trim() ? base.trimEnd() + ' ' : '' })
                else if (attachments.length >= 8) {
                  notify('单次最多添加 8 个附件')
                  return
                } else if (
                  !attachments.some(
                    (a) => a.name === item.name && a.kind === 'text' && a.text === item.text,
                  )
                )
                  update({
                    text: base,
                    attachments: [
                      ...attachments,
                      { kind: 'text', name: item.name, text: item.text },
                    ],
                  })
                close()
                field.current?.focus()
              }}
            >
              {item.name}
              <small>
                {item.type === 'prompt' ? '预设' : '本地资料'} · {item.text.length} 字符
              </small>
            </button>
          ))}
        </div>
        <OpticalButton
          variant="tint"
          onClick={() => {
            close()
            navigate('knowledge')
          }}
        >
          管理预设与资料
        </OpticalButton>
      </div>
    </ModalDrawer>
  )
}
