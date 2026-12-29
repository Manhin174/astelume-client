import { lazy, useMemo, useState } from 'react'
import { OpticalCheckbox, ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import type { Project } from '@astelume/core-sdk'
import { OptionalPanel } from '../OptionalPanel'
import { useShell } from '../context'
import type { Chat } from './useConversations'

const KnowledgeIndex = lazy(() => import('./KnowledgeIndex'))
export default function ProjectEditor({
  chat,
  project,
  focusDocument,
  close,
}: {
  chat: Pick<Chat, 'indexScope' | 'projects' | 'saveProject' | 'deleteProject'>
  focusDocument?: string
  project: Project
  close: () => void
}) {
  const { adapter } = useShell()
  const [next, setNext] = useState(project)
  const [confirm, setConfirm] = useState(false)
  const existing = chat.projects.some((p) => p.id === project.id)
  const references = useMemo(() => {
    try {
      return adapter.capabilities.knowledge.service
        ?.list()
        .filter((item) => item.type === 'reference')
    } catch {
      return []
    }
  }, [adapter])
  return (
    <ModalDrawer
      title={confirm ? '删除项目' : existing ? '编辑项目' : '新建项目'}
      mode="modal"
      onClose={close}
      footer={
        <>
          {existing && !confirm && (
            <OpticalButton variant="danger" onClick={() => setConfirm(true)}>
              删除项目
            </OpticalButton>
          )}
          <OpticalButton onClick={confirm ? () => setConfirm(false) : close}>取消</OpticalButton>
          <OpticalButton
            variant={confirm ? 'danger' : 'primary'}
            disabled={!confirm && !next.name.trim()}
            onClick={() => {
              if (confirm) chat.deleteProject(project.id)
              else if (!chat.saveProject(next)) return
              close()
            }}
          >
            {confirm ? '确认删除' : '保存项目'}
          </OpticalButton>
        </>
      }
    >
      {confirm ? (
        <p>删除「{project.name}」的设置与本机知识库索引，保留会话和原始文件。</p>
      ) : (
        <div className="stack">
          <label className="field">
            项目名称
            <input
              className="input"
              data-autofocus
              value={next.name}
              maxLength={80}
              onChange={(e) => setNext({ ...next, name: e.target.value })}
            />
          </label>
          <label className="field">
            项目系统提示词
            <textarea
              className="input"
              rows={5}
              value={next.systemPrompt}
              onChange={(e) => setNext({ ...next, systemPrompt: e.target.value })}
            />
          </label>
          {existing ? (
            <OptionalPanel>
              <KnowledgeIndex
                project={next}
                scope={chat.indexScope}
                update={setNext}
                focusDocument={focusDocument}
              />
            </OptionalPanel>
          ) : (
            <small>保存项目后，可在「编辑项目」添加知识库文档。</small>
          )}
          <strong>常驻本地参考资料</strong>
          <p className="subtle">
            仅项目内的对话会在推理时发送这些资料。可在「预设与知识库」中维护原文。
          </p>
          {!references?.length && <small>尚无本地参考资料。</small>}
          {references?.map((r) => (
            <label key={r.id} className="row">
              <OpticalCheckbox
                checked={next.references.includes(r.id)}
                onChange={(isChecked) =>
                  setNext({
                    ...next,
                    references: isChecked
                      ? [...next.references, r.id]
                      : next.references.filter((id) => id !== r.id),
                  })
                }
              />
              {r.name}
            </label>
          ))}
        </div>
      )}
    </ModalDrawer>
  )
}
