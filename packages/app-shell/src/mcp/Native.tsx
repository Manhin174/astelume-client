import { OpticalRadio } from '@astelume/ui-kit'
import { useState } from 'react'
import { Archive, FolderCheck, Globe2, History, Plus, ServerCog } from 'lucide-react'
import { OpticalButton, ModalDrawer, StatusPill } from '@astelume/ui-kit'
import {
  mcpEndpoint,
  mcpName,
  type McpCatalog,
  type McpServer,
  type McpSource,
} from '@astelume/core-sdk'
import type { McpProbe, McpReport, McpRequest, McpService } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { SectionTitle, SelectField } from '../shared'
import { Portable, ServerMeta } from './Portable'

const clients = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' }
const locations = {
  claude: '~/.claude.json',
  codex: '~/.codex/config.toml',
  cursor: '~/.cursor/mcp.json',
}
const labels = { missing: '尚无配置', available: '可读取', blocked: '读取受限' }
type Review =
  | { action: 'snapshot' }
  | { action: 'probe'; name: string; endpoint: string }
  | { action: 'rollback'; id: string; time: string }
  | { action: 'add'; name: string; endpoint: string }
  | { action: 'remove'; name: string }
const titles = {
  snapshot: '创建本机快照',
  rollback: '回滚 MCP 配置',
  probe: '授权单次探测',
  add: '添加 HTTPS 服务',
  remove: '移除服务',
}
const guidance = {
  snapshot: '将当前配置加密保存至本机。恢复需要这台设备的系统密钥链。',
  rollback:
    '先保存当前快照，只恢复原有 MCP 配置段。旧配置可能包含命令和凭据，第三方客户端重新加载时可能运行它们。',
  probe:
    '先创建加密快照，再向所选地址直连发送一次不带凭据的 HEAD 请求。5 秒超时，不跟随重定向、不调用工具。',
  add: '先创建加密快照，再添加这一个服务。第三方客户端可能在重新加载时建立连接，请核对地址。',
  remove: '先创建加密快照，再删除所选服务及其环境变量。其他服务和客户端设置保持不变。',
}
function stamp(value: string) {
  return new Date(value).toLocaleString('zh-CN')
}

export function Catalog({
  catalog,
  pick,
  selected,
}: {
  catalog: McpCatalog
  pick?: (row: McpServer) => void
  selected?: string
}) {
  const tabStop = catalog.servers.find((row) => row.name === selected) ?? catalog.servers[0]
  return (
    <section className="panel padded stack">
      <SectionTitle title="服务清单" icon={ServerCog}>
        <span className="tag mono">{catalog.servers.length} 项</span>
      </SectionTitle>
      <p className="subtle">
        只读查看，环境变量的值、请求头和命令行均已隐藏。{pick ? '请选择一项进行操作。' : ''}
      </p>
      {!catalog.servers.length && <div className="utility-result">未发现服务。</div>}
      <div
        className="mcp-list"
        role={pick ? 'radiogroup' : undefined}
        aria-label={pick ? '本机 MCP 服务' : undefined}
      >
        {catalog.servers.map((row) =>
          pick ? (
            <label key={row.name} className="mcp-entry">
              <OpticalRadio
                name="mcp-target"
                value={row.name}
                checked={selected === row.name}
                tabIndex={row === tabStop ? 0 : -1}
                onChange={() => pick(row)}
                aria-label={'选择 ' + row.name}
              />
              <ServerMeta row={row} />
            </label>
          ) : (
            <article key={row.name} className="mcp-entry">
              <ServerMeta row={row} />
            </article>
          ),
        )}
      </div>
    </section>
  )
}

function AddServer({
  busy,
  report,
  review,
}: {
  busy: boolean
  report: McpReport
  review: (r: Review) => void
}) {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const endpoint = mcpEndpoint(url.trim())
  const unique = !report.servers.some((row) => row.name === name)
  return (
    <section className="panel padded stack">
      <SectionTitle title="新增服务" icon={Plus} />
      <label className="field">
        服务名称
        <input
          className="input"
          maxLength={64}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如 docs"
        />
      </label>
      <label className="field">
        HTTPS 地址
        <input
          className="input mono"
          type="url"
          value={url}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.org/mcp"
        />
      </label>
      <p className="subtle">
        仅限公开 HTTPS 域名的根路径、/mcp、/sse、/v1/mcp 或 /api/mcp。请勿输入授权信息和查询参数。
      </p>
      {!unique && <small className="signal">已有同名服务。</small>}
      <div>
        <OpticalButton
          disabled={busy || !mcpName(name) || !unique || !endpoint}
          onClick={() => endpoint && review({ action: 'add', name, endpoint })}
        >
          核对新增配置
        </OpticalButton>
      </div>
    </section>
  )
}

export function Native({
  report,
  reports,
  changeSource,
  service,
  refresh,
  scanning,
}: {
  report: McpReport
  reports: McpReport[]
  changeSource: (s: McpSource) => void
  service: McpService
  refresh: () => Promise<void>
  scanning: boolean
}) {
  const [selected, setSelected] = useState('')
  const [pending, setPending] = useState<Review>()
  const [probe, setProbe] = useState<McpProbe & { name: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { notify } = useShell()
  const { source, revision } = report
  const [snapshot, setSnapshot] = useState('')
  const archived = report.snapshots.find((item) => item.id === snapshot)
  const row = report.servers.find((item) => item.name === selected)
  const locked = busy || scanning || report.status === 'blocked'
  async function run(review: Review) {
    if (locked) return
    const request: McpRequest = { source, revision, confirmed: true }
    setBusy(true)
    setError('')
    setProbe(undefined)
    try {
      switch (review.action) {
        case 'snapshot':
          await service.snapshot(request)
          notify('已保存本机加密快照')
          break
        case 'rollback':
          await service.rollback(request, review.id)
          notify('已恢复 MCP 配置段')
          break
        case 'probe':
          setProbe({ ...(await service.probe(request, review.name)), name: review.name })
          break
        default:
          await service.apply(request, review)
          notify('已保存配置和回滚快照')
      }
      setSnapshot('')
      if (review.action !== 'probe') setSelected('')
    } catch {
      setError('操作未确认。请核对配置变动、备份目录和密钥链状态，再重新选择。')
    } finally {
      setPending(undefined)
      await refresh()
      setBusy(false)
    }
  }
  return (
    <div className="mcp-grid">
      <div className="stack">
        <section className="panel padded stack">
          <SectionTitle title="受控配置" icon={FolderCheck}>
            <StatusPill tone={report.status === 'blocked' ? 'caution' : 'neutral'}>
              {labels[report.status]}
            </StatusPill>
          </SectionTitle>
          <SelectField
            label="MCP 客户端"
            disabled={busy || scanning}
            value={source}
            onChange={changeSource}
            options={reports.map((r) => ({
              value: r.source,
              label: clients[r.source] + ' · ' + r.servers.length + ' 项',
            }))}
          />
          <code>{locations[source]}</code>
          {report.status === 'blocked' && (
            <p className="signal">配置格式、路径或权限不受支持，已暂停操作。</p>
          )}
          {error && (
            <p role="alert" className="signal">
              {error}
            </p>
          )}
        </section>
        <Catalog
          catalog={report}
          selected={selected}
          pick={(item) => {
            setSelected(item.name)
            setProbe(undefined)
          }}
        />
        <section className="panel padded stack">
          <SectionTitle title="单项连通测试" icon={Globe2}>
            <span className="tag mono">HEAD · 5 s</span>
          </SectionTitle>
          <p>
            {row?.endpoint
              ? '已选 ' + row.name + '。仅检查 HTTP 响应，不能据此判断工具可用性。'
              : '请选择公开 HTTPS 服务或已配置的本机回环服务。不会执行 stdio 脚本或发送认证信息。'}
          </p>
          <div className="row wrap">
            <OpticalButton
              variant="tint"
              disabled={locked || !row?.endpoint}
              onClick={() =>
                row?.endpoint &&
                setPending({ action: 'probe', name: row.name, endpoint: row.endpoint })
              }
            >
              探测所选服务
            </OpticalButton>
            <OpticalButton
              variant="ghost"
              disabled={locked || !row}
              onClick={() => row && setPending({ action: 'remove', name: row.name })}
            >
              移除所选服务
            </OpticalButton>
          </div>
          {probe && (
            <div role="status" className="utility-result">
              <strong>
                {probe.name} ·{' '}
                {probe.timedOut
                  ? '请求超时'
                  : probe.status
                    ? 'HTTP ' + probe.status
                    : '未收到 HTTP 响应'}
              </strong>
              <span className="mono">{probe.elapsedMs} ms</span>
            </div>
          )}
        </section>
        <AddServer key={revision} busy={locked} report={report} review={setPending} />
      </div>
      <div className="stack">
        <section className="panel padded stack">
          <SectionTitle title="本机加密快照" icon={Archive}>
            <span className="tag">系统密钥链</span>
          </SectionTitle>
          <p>
            每次修改和测试前都会自动备份。回滚仅影响当前客户端的 MCP 配置段。这里显示最近 32 份。
          </p>
          <SelectField
            label="选择本机快照"
            value={snapshot}
            onChange={setSnapshot}
            disabled={locked || !report.snapshots.length}
            options={[
              { value: '', label: report.snapshots.length ? '选择需恢复的快照' : '暂无快照' },
              ...report.snapshots.map((s) => ({
                value: s.id,
                label: stamp(s.createdAt) + ' · ' + s.id.slice(0, 8),
              })),
            ]}
          />
          <div className="row wrap">
            <OpticalButton
              disabled={locked || report.status !== 'available'}
              onClick={() => setPending({ action: 'snapshot' })}
            >
              保存当前快照
            </OpticalButton>
            <OpticalButton
              disabled={locked || !archived}
              onClick={() =>
                archived &&
                setPending({ action: 'rollback', id: archived.id, time: stamp(archived.createdAt) })
              }
            >
              <History size={15} />
              回滚配置
            </OpticalButton>
          </div>
        </section>
        <Portable
          locked={locked}
          catalog={report.status === 'available' ? report : undefined}
          restore={(item) =>
            item.endpoint &&
            !item.protected &&
            setPending({ action: 'add', name: item.name, endpoint: item.endpoint })
          }
        />
      </div>
      {pending && (
        <ModalDrawer
          title={titles[pending.action]}
          mode="modal"
          onClose={() => !busy && setPending(undefined)}
          footer={
            <>
              <OpticalButton disabled={busy} onClick={() => setPending(undefined)}>
                取消
              </OpticalButton>
              <OpticalButton
                disabled={locked}
                variant={
                  pending.action === 'remove' || pending.action === 'rollback'
                    ? 'danger'
                    : 'primary'
                }
                onClick={() => void run(pending)}
              >
                {busy ? '正在处理' : '确认' + titles[pending.action]}
              </OpticalButton>
            </>
          }
        >
          <div className="stack">
            <div className="utility-result">
              <strong>{clients[source]}</strong>
              <code>{locations[source]}</code>
              {'name' in pending && <strong>{pending.name}</strong>}
              {'endpoint' in pending && <code>{pending.endpoint}</code>}
              {'time' in pending && (
                <>
                  <span>{pending.time}</span>
                  <code>{pending.id}</code>
                </>
              )}
            </div>
            <p>{guidance[pending.action]}</p>
          </div>
        </ModalDrawer>
      )}
    </div>
  )
}
