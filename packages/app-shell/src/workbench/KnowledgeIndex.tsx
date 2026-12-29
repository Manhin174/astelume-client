import { useEffect, useRef, useState } from 'react'
import { Database, Trash2 } from 'lucide-react'
import { OpticalButton, Switch } from '@astelume/ui-kit'
import { fileAccept, indexDocument, type IndexedDocument, type Project } from '@astelume/core-sdk'
import { useShell } from '../context'
import { readFile } from './files'

export default function KnowledgeIndex({
  project,
  scope,
  update,
  focusDocument,
}: {
  focusDocument?: string
  project: Project
  scope: string
  update: (p: Project) => void
}) {
  const { adapter, gateway, notify } = useShell()
  const db = adapter.projectIndex
  const [docs, setDocs] = useState<IndexedDocument[]>([])
  const [busy, working] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  const stop = useRef<AbortController>(undefined)
  const load = async () => setDocs((await db?.list(scope, project.id)) ?? [])
  useEffect(() => {
    void load().catch(() => setError('无法读取本地索引'))
    return () => stop.current?.abort()
  }, [project.id, scope, db])
  const target = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focusDocument || !target.current) return
    target.current.focus({ preventScroll: true })
    target.current.scrollIntoView?.({ block: 'center' })
  }, [docs, focusDocument])
  async function add(files: File[]) {
    if (!db || busy || !files.length) return
    working(true)
    setError('')
    let count = 0
    try {
      if (files.length > 24) throw new Error('一次最多添加 24 份文档')
      for (const f of files) {
        const file = await readFile(f)
        if (file.kind !== 'text') throw new Error('请选择有文字内容的文档或代码')
        if (gateway.containsSecret(file.name) || gateway.containsSecret(file.text))
          throw new Error('请先清除文档中的凭据')
        await db.save(scope, project.id, indexDocument(crypto.randomUUID(), file.name, file.text))
        count++
      }
    } catch (e) {
      setError(
        e instanceof Error && /^(请选择|仅|文件|单|请|一次|文档)/.test(e.message)
          ? e.message
          : '文档未能加入本机索引',
      )
    } finally {
      await load().catch(() => setError('无法刷新索引'))
      window.dispatchEvent(new Event('astelume:index'))
      setStatus('新增 ' + count + ' 份文档')
      working(false)
    }
  }
  async function embed() {
    const model = project.embeddingModel?.trim()
    if (!db || !model || gateway.demo || busy || gateway.containsSecret(model)) return
    const controller = new AbortController()
    stop.current = controller
    working(true)
    setError('')
    try {
      for (const doc of docs) {
        if (doc.vectorModel === model && doc.vectors?.length === doc.chunks.length) continue
        if (gateway.containsSecret(doc.text)) throw new Error()
        const vectors: number[][] = []
        for (let i = 0; i < doc.chunks.length; i += 32) {
          setStatus('生成向量 · ' + doc.name + ' ' + i + ' / ' + doc.chunks.length)
          const batch = doc.chunks.slice(i, i + 32).map((c) => doc.text.slice(c.start, c.end))
          vectors.push(...(await gateway.client.embed(model, batch, controller.signal)))
        }
        controller.signal.throwIfAborted()
        await db.save(scope, project.id, { ...doc, vectors, vectorModel: model })
      }
      setStatus('向量已在本机保存，保存项目后启用混合检索')
    } catch {
      setError('向量生成未完成，仍可使用本地 BM25 检索')
    } finally {
      working(false)
      await load().catch(() => {})
      window.dispatchEvent(new Event('astelume:index'))
    }
  }
  return (
    <section className="kb-index stack" aria-label="项目知识库">
      <h3 className="row">
        <Database size={16} />
        项目知识库 · {docs.length} 份
      </h3>
      <div
        className="kb-drop"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void add([...e.dataTransfer.files])
        }}
      >
        <input
          aria-label="添加知识库文档"
          ref={ref}
          type="file"
          hidden
          multiple
          accept={fileAccept}
          onChange={(e) => {
            void add(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        <OpticalButton variant="tint" disabled={busy || !db} onClick={() => ref.current?.click()}>
          添加文档
        </OpticalButton>
        <small>
          或拖入 PDF、DOCX、XLSX、Markdown 和代码。仅本机建立 BM25
          索引，不同步原文件。增删立即生效。
        </small>
      </div>
      {docs.map((doc) => (
        <div
          className="spread"
          key={doc.id}
          tabIndex={-1}
          data-reference={doc.id === focusDocument}
          ref={doc.id === focusDocument ? target : undefined}
        >
          <span>
            {doc.name} · {doc.chunks.length} 段 {doc.vectorModel ? '· 已向量化' : ''}
          </span>
          <OpticalButton
            variant="ghost"
            iconOnly
            disabled={busy}
            aria-label={'移除文档 ' + doc.name}
            onClick={async () => {
              try {
                await db!.remove(scope, project.id, doc.id)
                await load()
                window.dispatchEvent(new Event('astelume:index'))
              } catch {
                notify('无法移除文档')
              }
            }}
          >
            <Trash2 size={15} />
          </OpticalButton>
        </div>
      ))}
      <div className="spread wrap">
        <span>Embedding 混合检索 · RRF</span>
        <Switch
          label="Embedding 混合检索"
          checked={project.embeddingModel !== undefined}
          onChange={(v) =>
            update({ ...project, embeddingModel: v ? 'text-embedding-3-small' : undefined })
          }
        />
      </div>
      {project.embeddingModel !== undefined && (
        <>
          <label className="field">
            Embedding 模型
            <input
              className="input mono"
              maxLength={90}
              value={project.embeddingModel}
              onChange={(e) => update({ ...project, embeddingModel: e.target.value })}
            />
          </label>
          <small>
            生成向量时会把分段正文发给当前网关，后续发送问题时也会提交查询用于向量检索，可能额外计费。
            {gateway.demo ? '演示模式仅使用本地 BM25。' : ''}
          </small>
          <OpticalButton
            disabled={!docs.length || !project.embeddingModel.trim() || gateway.demo || busy}
            onClick={() => void embed()}
          >
            确认发送分段并生成向量
          </OpticalButton>
        </>
      )}
      {status && <small role="status">{status}</small>}
      {error && (
        <small role="alert" className="signal">
          {error}
        </small>
      )}
    </section>
  )
}
