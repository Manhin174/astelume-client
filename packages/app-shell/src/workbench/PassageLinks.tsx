import { lazy, useEffect, useRef, useState } from 'react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { FolderOpen, LocateFixed } from 'lucide-react'
import type { Passage } from '@astelume/core-sdk'
import { useShell } from '../context'
import { OptionalPanel } from '../OptionalPanel'
import type { Chat } from './useConversations'

const ProjectEditor = lazy(() => import('./ProjectEditor'))

export default function PassageLinks({
  passages,
  chat,
}: {
  passages: Passage[]
  chat: Pick<Chat, 'indexScope' | 'projects' | 'saveProject' | 'deleteProject'>
}) {
  const { adapter, notify } = useShell()
  const [selection, set] = useState<{ text: string; ref: Passage; name: string }>()
  const [editing, edit] = useState(false)
  const mark = useRef<HTMLElement>(null)
  const ticket = useRef(0)
  const project = chat.projects.find((p) => p.id === selection?.ref.projectId)
  useEffect(() => {
    set(undefined)
    edit(false)
    return () => {
      ticket.current++
    }
  }, [chat.indexScope, passages])
  function locate() {
    mark.current?.scrollIntoView?.({ block: 'center' })
  }
  useEffect(() => {
    if (!selection || editing) return
    const frame = requestAnimationFrame(locate)
    return () => cancelAnimationFrame(frame)
  }, [selection, editing])
  async function open(ref: Passage) {
    const request = ++ticket.current
    try {
      // Reopen the scoped index locally. Never copy a document or its snippet
      // into the conversation record, exported answers or sync envelopes.
      const docs = await adapter.projectIndex?.list(chat.indexScope, ref.projectId)
      if (request !== ticket.current) return
      const doc = docs?.find((d) => d.id === ref.documentId)
      if (!doc || !doc.chunks.some((c) => c.start === ref.start && c.end === ref.end))
        throw new Error()
      set({ ref, text: doc.text, name: doc.name })
    } catch {
      if (request === ticket.current) notify('来源已移除或不在当前设备上')
    }
  }
  const close = () => {
    ticket.current++
    edit(false)
    set(undefined)
  }
  return (
    <div className="kb-links row wrap" role="group" aria-label="项目引用">
      {passages.map((p, i) => (
        <button
          type="button"
          key={i}
          aria-haspopup="dialog"
          onClick={() => void open(p)}
          data-tooltip={p.title}
        >
          [KB-{i + 1}] {p.title}
        </button>
      ))}
      {selection &&
        (editing && project ? (
          <OptionalPanel close={close}>
            <ProjectEditor
              chat={chat}
              project={project}
              focusDocument={selection.ref.documentId}
              close={close}
            />
          </OptionalPanel>
        ) : (
          <ModalDrawer
            title={'知识库原文 · ' + selection.name}
            onClose={close}
            footer={
              <>
                <OpticalButton onClick={locate}>
                  <LocateFixed size={15} />
                  回到命中段落
                </OpticalButton>
                {project && (
                  <OpticalButton variant="tint" onClick={() => edit(true)}>
                    <FolderOpen size={15} />
                    前往项目资料
                  </OpticalButton>
                )}
              </>
            }
          >
            <div className="stack">
              <small>
                {project?.name ?? '本机索引'} · 命中 {selection.ref.end - selection.ref.start}{' '}
                个字符
              </small>
              <pre className="kb-passage">
                {selection.text.slice(0, selection.ref.start)}
                <mark ref={mark}>
                  {selection.text.slice(selection.ref.start, selection.ref.end)}
                </mark>
                {selection.text.slice(selection.ref.end)}
              </pre>
            </div>
          </ModalDrawer>
        ))}
    </div>
  )
}
