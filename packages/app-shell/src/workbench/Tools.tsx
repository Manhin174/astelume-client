import { useEffect, useState } from 'react'
import { ModalDrawer, OpticalButton, Switch } from '@astelume/ui-kit'
import type { McpReport } from '@astelume/platform-bridge'
import { redactPrivate } from '@astelume/core-sdk'
import { useShell } from '../context'
import type { Chat } from './useConversations'
import { isReadOnly, type ToolChoice } from './useTools'

export default function Tools({ chat, close }: { chat: Chat; close: () => void }) {
  const { adapter, navigate, gateway } = useShell()
  const service = adapter.capabilities.mcp.service
  const [reports, list] = useState<McpReport[]>([])
  const [options, set] = useState<ToolChoice[]>([])
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const { mount, choices } = chat.tools
  useEffect(() => {
    if (service)
      void service
        .scan()
        .then(list)
        .catch(() => fail('无法读取 MCP 配置'))
  }, [service])
  const servers = reports.flatMap((r) =>
    r.servers
      .filter((s) => s.endpoint && ['loopback', 'https'].includes(s.transport))
      .map((s) => ({ r, s })),
  )
  async function load(r: McpReport, name: string) {
    wait(true)
    fail('')
    try {
      const tools = await service!.tools(
        { source: r.source, revision: r.revision, confirmed: true },
        name,
        chat.current.id,
      )
      const safe = tools.filter(
        (t) =>
          !gateway.containsSecret(JSON.stringify(t)) &&
          redactPrivate(JSON.stringify(t)) === JSON.stringify(t),
      )
      set(safe.map((t) => ({ ...t, server: r.source + ' / ' + name })))
      if (!safe.length) fail('未发现可安全挂载的工具')
    } catch {
      fail('未能读取工具，请确认服务已启动并支持 Streamable HTTP')
    } finally {
      wait(false)
    }
  }
  async function change(t: ToolChoice, enabled: boolean) {
    wait(true)
    fail('')
    try {
      await mount(t, enabled)
    } catch (e) {
      fail(
        e instanceof Error && e.message.startsWith('工具名称')
          ? e.message
          : '工具授权失败，请重新读取服务',
      )
    } finally {
      wait(false)
    }
  }
  return (
    <ModalDrawer title="会话工具 · MCP" onClose={close} mode="modal">
      <div className="stack">
        <p className="subtle">
          只对本机当前会话授权。选中的只读工具可按需调用，其余每次需审批。结果会发给模型，可能产生额外费用。
        </p>
        {gateway.demo && <small>演示模式不会触发工具。</small>}
        {choices.map((t) => (
          <div key={t.handle} className="spread wrap">
            <span>
              {t.server} · {t.name}
            </span>
            <OpticalButton disabled={busy} onClick={() => void change(t, false)}>
              解除挂载
            </OpticalButton>
          </div>
        ))}
        {!service ? (
          <p>浏览器不直接执行本机工具。请在桌面端配置受控 MCP 服务。</p>
        ) : (
          <>
            <h3>选择服务并读取工具</h3>
            {servers.map(({ r, s }) => (
              <OpticalButton
                key={r.source + s.name}
                disabled={busy}
                onClick={() => void load(r, s.name)}
              >
                {r.source} · {s.name} · {s.endpoint}
              </OpticalButton>
            ))}
            {!servers.length && (
              <small>暂无可用 HTTP 服务。不会启动本机命令或传递配置中的密钥。</small>
            )}
            {options.map((t) => {
              const active = choices.find((c) => c.server === t.server && c.name === t.name)
              return (
                <div className="spread tool-choice" key={t.handle}>
                  <div>
                    <strong>{t.name}</strong> · {isReadOnly(t) ? '只读' : '逐次审批'}
                    <p className="subtle">{t.description}</p>
                  </div>
                  <Switch
                    label={'挂载 ' + t.name}
                    checked={!!active}
                    disabled={busy || chat.busy}
                    onChange={(v) => void change(active ?? t, v)}
                  />
                </div>
              )
            })}
          </>
        )}
        {busy && <small role="status">正在核对授权…</small>}
        {error && (
          <p role="alert" className="signal">
            {error}
          </p>
        )}
        <OpticalButton
          onClick={() => {
            close()
            navigate('mcp')
          }}
        >
          管理 MCP 服务
        </OpticalButton>
      </div>
    </ModalDrawer>
  )
}
