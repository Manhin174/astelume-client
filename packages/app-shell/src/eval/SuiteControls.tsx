import { useState } from 'react'
import { FolderOpen, Save, Trash2 } from 'lucide-react'
import { ModalDrawer, OpticalButton, OpticalSelect } from '@astelume/ui-kit'
import { useShell } from '../context'
import { deleteSuite, listSuites, saveSuite, type Suite, type SuiteDraft } from './suites'

export function SuiteControls({
  draft,
  load,
  scope,
  running,
  valid,
}: {
  scope: string
  draft: SuiteDraft
  load: (value: Suite) => boolean
  running: boolean
  valid: boolean
}) {
  const { gateway, notify } = useShell()
  const [name, setName] = useState('')
  const [suites, setSuites] = useState(() => listSuites(scope, gateway.containsSecret))
  const [selected, setSelected] = useState('')
  const [remove, setRemove] = useState<Suite>()
  const active = suites.find((s) => s.name === selected) ?? suites[0]
  function save() {
    try {
      const rows = saveSuite(scope, { ...draft, name }, gateway.containsSecret)
      setSuites(rows)
      setSelected(name.trim())
      setName('')
      notify('评测套件已保存到本机', { tone: 'positive' })
    } catch (e) {
      notify(
        e instanceof Error && e.name === 'Error' ? e.message : '无法保存，请检查本机剩余空间。',
        { tone: 'negative' },
      )
    }
  }
  return (
    <section className="panel padded eval-suites" aria-label="本地评测套件">
      <div className="stack">
        <h2>本地评测套件</h2>
        <small>
          按网关和账号在本机明文保存模板、样例与目标。请移除隐私和凭据。加载后需手动运行。
        </small>
      </div>
      <div className="suite-actions">
        <input
          className="input"
          aria-label="套件名称"
          placeholder="套件名称"
          maxLength={64}
          value={name}
          disabled={running}
          onChange={(e) => setName(e.target.value)}
        />
        <OpticalButton disabled={running || !valid || !name.trim()} variant="tint" onClick={save}>
          <Save size={15} />
          保存套件
        </OpticalButton>
      </div>
      <div className="suite-actions">
        <OpticalSelect
          label="已保存套件"
          value={active?.name ?? ''}
          placeholder="尚无套件"
          disabled={running}
          options={suites.map((s) => ({
            value: s.name,
            label: s.name,
            subtitle: s.cases.length + ' 个样例 · ' + s.targets.length + ' 条线路',
          }))}
          onChange={setSelected}
        />
        <OpticalButton
          disabled={running || !active}
          onClick={() => {
            if (active && load(active)) notify('已加载套件，请核对后再运行')
          }}
        >
          <FolderOpen size={15} />
          加载套件
        </OpticalButton>
        <OpticalButton
          iconOnly
          aria-label="删除套件"
          disabled={running || !active}
          variant="ghost"
          onClick={() => setRemove(active)}
        >
          <Trash2 size={16} />
        </OpticalButton>
      </div>
      {remove && (
        <ModalDrawer
          title="删除本地评测套件"
          mode="modal"
          onClose={() => setRemove(undefined)}
          footer={
            <OpticalButton
              variant="danger"
              onClick={() => {
                try {
                  setSuites(deleteSuite(scope, remove.name, gateway.containsSecret))
                  setSelected('')
                  notify('已删除套件')
                } catch {
                  notify('无法删除，请检查本机存储。', { tone: 'negative' })
                }
                setRemove(undefined)
              }}
            >
              确认删除套件
            </OpticalButton>
          }
        >
          删除「{remove.name}」后，本页已加载的数据仍可继续编辑。
        </ModalDrawer>
      )}
    </section>
  )
}
