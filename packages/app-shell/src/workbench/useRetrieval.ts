import { useEffect, useMemo, useState } from 'react'
import {
  knowledgePrompt,
  retrieve,
  redactPrivate,
  type IndexedDocument,
  type Project,
} from '@astelume/core-sdk'
import { useShell } from '../context'
export function useRetrieval(scope: string, project: Project | undefined, text: string, next = '') {
  const { adapter, gateway, notify } = useShell()
  const [saved, setSaved] = useState<{ key: string; docs: IndexedDocument[] }>()
  const key = JSON.stringify([scope, project?.id])
  useEffect(() => {
    if (!project || !adapter.projectIndex) return
    let active = true
    function load() {
      void adapter
        .projectIndex!.list(scope, project!.id)
        .then((docs) => {
          if (active) setSaved({ key, docs })
        })
        .catch(() => {
          if (active) {
            setSaved({ key, docs: [] })
            notify('本机知识库暂不可用')
          }
        })
    }
    load()
    window.addEventListener('astelume:index', load)
    return () => {
      active = false
      window.removeEventListener('astelume:index', load)
    }
  }, [key, adapter, notify])
  const docs = saved?.key === key ? saved.docs : undefined
  function useQuery(text: string) {
    const local = useMemo(
      () => (project && docs ? retrieve(project.id, docs, text) : []),
      [text, docs, key],
    )
    const model = project?.embeddingModel?.trim()
    const hybrid = !!(
      model &&
      !gateway.demo &&
      docs?.some((d) => d.vectorModel === model && d.vectors) &&
      text.trim() &&
      !gateway.containsSecret(text) &&
      redactPrivate(text) === text
    )
    async function search(signal: AbortSignal) {
      if (!hybrid || !project || !docs || !model) return local
      try {
        const vector = await gateway.client.embed(model, [text], signal)
        return retrieve(project.id, docs, text, { model, value: vector[0]! })
      } catch {
        if (!signal.aborted) notify('Embedding 暂不可用，本次使用本地 BM25 检索')
        return local
      }
    }
    return {
      local,
      hybrid,
      search,
      prompt: knowledgePrompt(local),
      pending: !!(project && adapter.projectIndex && !docs),
    }
  }
  const current = useQuery(text)
  const queued = useQuery(next)
  return { ...current, queued }
}
