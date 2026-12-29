import { lazy, useRef, useState } from 'react'
import { AtSign, FileText, Plus, Trash2 } from 'lucide-react'
import { ModalDrawer, OpticalButton, SegmentedPill } from '@astelume/ui-kit'
import { MAX_ATTACHMENT, type KnowledgeItem } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { indexDocument } from '@astelume/core-sdk'
import { readFile } from '../workbench/files'
import { usePreferences } from '../workbench/usePreferences'
import { saveBlocks, templates, variables } from './templates'
import { PageHeading, SectionTitle, SearchBar, Empty, SelectField } from '../shared'
import { OptionalPanel } from '../OptionalPanel'
import '../utilities.css'
const PromptFields = lazy(() => import('./PromptFields').then((m) => ({ default: m.PromptFields })))

function create(): KnowledgeItem {
  return { id: crypto.randomUUID(), name: '', type: 'prompt', text: '' }
}
export default function Knowledge() {
  const { adapter, notify, navigate, openDestination, gateway } = useShell()
  const store = adapter.capabilities.knowledge.service
  const [items, setItems] = useState(() => store?.list() ?? [])
  const [query, setQuery] = useState('')
  const [edit, setEdit] = useState(create)
  const [category, setCategory] = useState('')
  const [busy, setBusy] = useState(false)
  const reading = useRef(0)
  const { projects } = usePreferences()
  const [project, setProject] = useState('')
  const projectId = projects.find((p) => p.id === project)?.id ?? projects[0]?.id ?? ''
  const [remove, setRemove] = useState(false)
  const [template, setTemplate] = useState<KnowledgeItem>()
  function insert(draft: string) {
    setTemplate(undefined)
    openDestination({ page: 'workbench', draft })
  }
  function choosePrompt(item: KnowledgeItem) {
    if (gateway.containsSecret(item.text)) return notify('请先移除预设中的凭据')
    if (variables(item.text).length) setTemplate(item)
    else insert(item.text)
  }
  const existing = items.some((v) => v.id === edit.id)
  function save() {
    if (!store) return
    if (gateway.containsSecret(JSON.stringify(edit))) return notify('请从名称和正文中移除凭据')
    try {
      store.save({
        ...edit,
        name: edit.name.trim(),
        category: edit.type === 'prompt' ? edit.category?.trim() || undefined : undefined,
      })
      setItems(store.list())
      notify('已保存到当前设备')
    } catch {
      notify('保存失败，请检查名称、内容和本地空间')
    }
  }
  const long = edit.text.length > MAX_ATTACHMENT
  const categories = [
    ...new Set([...items, ...templates].flatMap((t) => (t.category ? [t.category] : []))),
  ]
  const filtered = items.filter(
    (i) =>
      (!category || i.category === category) &&
      [i.name, i.category ?? ''].join(' ').toLowerCase().includes(query.toLowerCase()),
  )
  async function load(file?: File) {
    if (!file) return
    if (!/\.(?:pdf|docx|xlsx|csv|txt|md|json|toml|ya?ml)$/i.test(file.name))
      return notify('请选择支持的文档格式')
    const ticket = ++reading.current
    setBusy(true)
    try {
      const data = await readFile(file)
      if (ticket !== reading.current) return
      if (data.kind !== 'text' || !data.text.trim()) throw new Error('没有可导入的文字')
      if (gateway.containsSecret(data.name) || gateway.containsSecret(data.text))
        throw new Error('请先从文件中移除凭据')
      setEdit({ ...create(), name: data.name.slice(0, 120), type: 'reference', text: data.text })
    } catch (error) {
      if (ticket === reading.current)
        notify(error instanceof Error ? gateway.redact(error.message) : '本地解析失败', {
          tone: 'negative',
        })
    } finally {
      if (ticket === reading.current) setBusy(false)
    }
  }
  function blocks() {
    if (!store || !edit.name.trim() || gateway.containsSecret(JSON.stringify(edit)))
      return notify('请先填写名称并移除凭据')
    try {
      const ids = saveBlocks(store, edit.name, edit.text)
      const next = store.list()
      setItems(next)
      setCategory('')
      setQuery('')
      setEdit(next.find((item) => item.id === ids[0]) ?? create())
      notify('已按段落保存 ' + ids.length + ' 份本地资料', { tone: 'positive' })
    } catch {
      notify('分块未完成，请检查内容和本机空间', { tone: 'negative' })
    }
  }
  async function index() {
    if (!adapter.projectIndex || !projectId || busy) return
    const scope = gateway.demo
      ? 'demo'
      : gateway.historyScope + '#' + (gateway.account?.user.id ?? 'manual')
    if (gateway.containsSecret(JSON.stringify(edit))) return notify('请先移除凭据')
    setBusy(true)
    try {
      const doc = indexDocument(crypto.randomUUID(), edit.name, edit.text)
      await adapter.projectIndex.save(scope, projectId, doc)
      window.dispatchEvent(new Event('astelume:index'))
      notify('已在项目中建立本地索引 · ' + doc.chunks.length + ' 个片段', { tone: 'positive' })
    } catch {
      notify('索引失败，请检查文档大小、敏感信息和本机空间', { tone: 'negative' })
    } finally {
      setBusy(false)
    }
  }
  function clone(template: KnowledgeItem) {
    if (!store) return
    const copy = { ...template, id: crypto.randomUUID() }
    try {
      store.save(copy)
      setItems(store.list())
      setEdit(copy)
      setQuery('')
      setCategory('')
      notify('已克隆到我的预设，可直接编辑')
    } catch {
      notify('克隆失败，请检查本地空间')
    }
  }
  return (
    <>
      <PageHeading title="Prompt 与本地知识库">
        <OpticalButton variant="tint" onClick={() => navigate('workbench')}>
          <AtSign size={16} />
          返回对话挂载
        </OpticalButton>
      </PageHeading>
      <div className="utility-grid">
        <section className="panel padded">
          <SectionTitle title="本地资料" icon={FileText}>
            <OpticalButton variant="ghost" onClick={() => setEdit(create())}>
              <Plus size={16} />
              新建
            </OpticalButton>
          </SectionTitle>
          <SearchBar placeholder="按名称查找" value={query} onChange={setQuery} />
          <div style={{ marginTop: 10 }}>
            <SelectField
              label="按分类筛选"
              value={category}
              onChange={setCategory}
              options={[
                { label: '全部分类', value: '' },
                ...categories.map((value) => ({ value, label: value })),
              ]}
            />
          </div>
          <div className="library-items">
            {filtered.map((i) => (
              <button
                type="button"
                className="nav-entry"
                key={i.id}
                aria-pressed={i.id === edit.id}
                onClick={() => setEdit(i)}
              >
                <span className="tag">{i.type === 'prompt' ? '预设' : '资料'}</span>
                {i.name}
                {i.category && <small>{i.category}</small>}
              </button>
            ))}
          </div>
          {!filtered.length && (
            <Empty>{query ? '没有匹配的条目' : '保存后，在输入框键入 @ 即可按需挂载。'}</Empty>
          )}
        </section>
        <section className="panel padded stack">
          <div className="spread wrap">
            <SegmentedPill<KnowledgeItem['type']>
              label="内容类型"
              value={edit.type}
              onChange={(type) => setEdit({ ...edit, type })}
              options={[
                { value: 'prompt', label: 'Prompt 预设' },
                { value: 'reference', label: '参考资料' },
              ]}
            />
            <label className="file-choose">
              {busy ? '本地处理中…' : '导入文档'}
              <input
                aria-label="导入文档"
                type="file"
                disabled={busy}
                accept=".pdf,.docx,.xlsx,.txt,.md,.csv,.json,.toml,.yaml,.yml"
                onChange={(e) => {
                  void load(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </label>
          </div>
          <small>
            仅在本机解析 PDF、DOCX、XLSX、CSV、TXT、MD、JSON、YAML 和 TOML。提取文本最多 512 KB。
          </small>
          {edit.type === 'prompt' && (
            <label className="field">
              分类标签
              <input
                className="input"
                maxLength={32}
                value={edit.category ?? ''}
                onChange={(e) => setEdit({ ...edit, category: e.target.value })}
                placeholder="例如 开发调试"
              />
            </label>
          )}
          <label className="field">
            名称
            <input
              className="input"
              maxLength={120}
              placeholder="例如 代码审阅清单"
              value={edit.name}
              onChange={(e) => setEdit({ ...edit, name: e.target.value })}
            />
          </label>
          <label className="field">
            正文
            <textarea
              className="input"
              rows={12}
              maxLength={long ? undefined : MAX_ATTACHMENT}
              value={edit.text}
              onChange={(e) => setEdit({ ...edit, text: e.target.value })}
            />
          </label>
          <div className="spread">
            <span className="subtle">本地明文保存，请勿包含密钥。</span>
            <code>
              {edit.text.length} / {MAX_ATTACHMENT}
            </code>
          </div>
          {edit.type === 'prompt' && (
            <small>
              用 {'{{变量}}'} 定义可填参数。{variables(edit.text).join('、')}
            </small>
          )}
          {long && (
            <div className="notice stack">
              <strong>正文超过 32,000 字符</strong>
              <span>可按段落分块为多份资料，也可直接加入项目知识库。</span>
              <OpticalButton
                variant="primary"
                disabled={busy || !edit.name.trim()}
                onClick={blocks}
              >
                自动分块入库
              </OpticalButton>
            </div>
          )}
          {edit.type === 'reference' && adapter.projectIndex && !!edit.text.trim() && (
            <div className="row wrap">
              {projectId ? (
                <>
                  <SelectField
                    label="索引到项目"
                    value={projectId}
                    onChange={setProject}
                    options={projects.map((p) => ({ value: p.id, label: p.name }))}
                  />
                  <OpticalButton
                    variant="tint"
                    disabled={busy || !edit.name.trim()}
                    onClick={() => void index()}
                  >
                    加入项目知识库
                  </OpticalButton>
                </>
              ) : (
                <OpticalButton onClick={() => navigate('workbench')}>
                  在工作台创建项目
                </OpticalButton>
              )}
            </div>
          )}
          <div className="row wrap">
            <OpticalButton
              variant="primary"
              disabled={busy || long || !edit.name.trim() || !edit.text.trim()}
              onClick={save}
            >
              {existing ? '保存更改' : '保存条目'}
            </OpticalButton>
            {edit.type === 'prompt' && (
              <OpticalButton
                variant="tint"
                disabled={busy || long || !edit.text.trim()}
                onClick={() => choosePrompt(edit)}
              >
                使用此预设
              </OpticalButton>
            )}
            {existing && (
              <OpticalButton variant="ghost" onClick={() => setRemove(true)}>
                <Trash2 size={16} />
                删除
              </OpticalButton>
            )}
          </div>
        </section>
      </div>
      <section className="panel padded stack" style={{ marginTop: 'var(--gap)' }}>
        <div className="spread wrap">
          <h2>内置模板库</h2>
          <small>点击使用可先填写变量，内容仅插入草稿。</small>
        </div>
        <div className="filter-chips row wrap" role="group" aria-label="模板分类">
          {['', ...new Set(templates.map((t) => t.category!))].map((name) => (
            <button
              type="button"
              key={name}
              aria-pressed={name === category}
              onClick={() => setCategory(name)}
            >
              {name || '全部模板'}
            </button>
          ))}
        </div>
        <div className="prompt-library">
          {templates
            .filter(
              (t) =>
                (!category || category === t.category) &&
                [t.name, t.category, t.text]
                  .join(' ')
                  .toLowerCase()
                  .includes(query.trim().toLowerCase()),
            )
            .map((t) => (
              <article key={t.id}>
                <small>{t.category}</small>
                <h3>{t.name}</h3>
                <p>{t.text}</p>
                <div className="row wrap">
                  {variables(t.text).map((v) => (
                    <span className="tag" key={v}>
                      {v}
                    </span>
                  ))}
                </div>
                <div className="row wrap">
                  <OpticalButton
                    aria-label={'使用模板 · ' + t.name}
                    variant="primary"
                    onClick={() => choosePrompt(t)}
                  >
                    使用模板
                  </OpticalButton>
                  <OpticalButton
                    aria-label={'克隆到我的预设 · ' + t.name}
                    disabled={busy}
                    variant="tint"
                    onClick={() => clone(t)}
                  >
                    克隆到我的预设
                  </OpticalButton>
                </div>
              </article>
            ))}
        </div>
      </section>
      {template && (
        <OptionalPanel close={() => setTemplate(undefined)}>
          <PromptFields
            prompt={template.text}
            title={template.name}
            insert={insert}
            close={() => setTemplate(undefined)}
          />
        </OptionalPanel>
      )}
      {remove && (
        <ModalDrawer
          title="删除本地条目"
          mode="modal"
          onClose={() => setRemove(false)}
          footer={
            <OpticalButton
              variant="danger"
              onClick={() => {
                try {
                  store?.remove(edit.id)
                  setEdit(create())
                  setItems(store?.list() ?? [])
                  setRemove(false)
                } catch {
                  notify('删除失败')
                }
              }}
            >
              确认删除
            </OpticalButton>
          }
        >
          删除「{edit.name}」后，已发送的会话仍保留相关内容。
        </ModalDrawer>
      )}
    </>
  )
}
